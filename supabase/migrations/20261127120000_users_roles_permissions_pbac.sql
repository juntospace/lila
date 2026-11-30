-- ============================================================================
-- Migration: Users, Roles & Atomic Permissions (PBAC)
--
-- Introduces a strict Permission-Based Access Control (PBAC) model:
--   - `permissions`: immutable catalog of atomic feature capabilities.
--   - `roles`: named groups of permissions with a human-readable `label`.
--   - `role_permissions`: many-to-many mapping of roles to permissions.
--   - `user_roles`: many-to-many mapping of users to roles.
--
-- Features, server guards, and PostgreSQL RLS policies check ONLY permissions
-- via `public.has_permission(key)`, never role names/slugs.
-- ============================================================================

-- =============================================================
-- 1. Extend user_profiles with structured name & invite metadata
-- =============================================================

alter table public.user_profiles
  add column if not exists first_name text,
  add column if not exists last_name text,
  add column if not exists invited_by uuid references auth.users(id) on delete set null,
  add column if not exists invited_at timestamptz,
  add column if not exists welcome_email_sent_at timestamptz,
  add column if not exists first_login_at timestamptz;

-- Backfill first_name / last_name from full_name for existing rows
update public.user_profiles
set
  first_name = coalesce(
    first_name,
    nullif(split_part(btrim(coalesce(full_name, '')), ' ', 1), '')
  ),
  last_name = coalesce(
    last_name,
    case
      when position(' ' in btrim(coalesce(full_name, ''))) > 0
        then nullif(btrim(substring(btrim(full_name) from position(' ' in btrim(full_name)) + 1)), '')
      else null
    end
  ),
  first_login_at = coalesce(first_login_at, created_at)
where first_name is null or first_login_at is null;

-- =============================================================
-- 2. PBAC Tables: permissions, roles, role_permissions, user_roles
-- =============================================================

create table if not exists public.permissions (
  key text primary key,
  module text not null,
  label text not null,
  description text not null default '',
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  label text not null,
  description text not null default '',
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint roles_slug_not_empty check (length(btrim(slug)) > 0),
  constraint roles_label_not_empty check (length(btrim(label)) > 0)
);

drop trigger if exists roles_set_updated_at on public.roles;
create trigger roles_set_updated_at
before update on public.roles
for each row execute function public.set_updated_at();

create table if not exists public.role_permissions (
  -- Cascade justified: deleting a custom role cleans up its permission links.
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_key text not null references public.permissions(key) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (role_id, permission_key)
);

create index if not exists role_permissions_permission_key_idx
  on public.role_permissions (permission_key);

create table if not exists public.user_roles (
  -- Cascade on user delete cleans up assignments; restrict on role delete
  -- prevents deleting a role that is still assigned to users.
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  role_id uuid not null references public.roles(id) on delete restrict,
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, role_id)
);

create index if not exists user_roles_role_id_idx
  on public.user_roles (role_id);

-- Extend operator_allowlist with structured name + role_id reference
alter table public.operator_allowlist
  add column if not exists first_name text,
  add column if not exists last_name text,
  add column if not exists role_id uuid references public.roles(id) on delete restrict;

-- =============================================================
-- 3. Seed Atomic Permissions & Default Roles
-- =============================================================

insert into public.permissions (key, module, label, description, sort_order)
values
  ('portfolio:view',          'Cartera',            'Ver cartera y reportes',             'Acceder a instantáneas de cartera, Reporte Junta y Plan de Cobranzas.', 10),
  ('portfolio:export',        'Cartera',            'Exportar cobranzas',                 'Descargar reportes de cobranzas en formato Excel (.xlsx).', 20),
  ('portfolio:write',         'Cartera',            'Cargar y eliminar snapshots',        'Subir respaldos de LoanDisk y eliminar instantáneas de cartera.', 30),
  ('portfolio:policy:manage', 'Cartera',            'Administrar políticas de riesgo',    'Crear y modificar versiones de políticas de provisión y riesgo.', 40),
  ('recon:view',              'Conciliación',       'Ver conciliación bancaria',          'Consultar cuentas bancarias, cargas, lotes y transacciones.', 50),
  ('recon:write',             'Conciliación',       'Operar conciliación y cargas',       'Crear cuentas, subir extractos, confirmar, rechazar y parear pagos.', 60),
  ('recon:export',            'Conciliación',       'Exportar reportes de conciliación',  'Descargar archivos Excel de conciliación BAC, BG y Yappy.', 70),
  ('audit:view',              'Auditoría',          'Ver auditoría de operadores',        'Consultar el registro de acciones manuales y eventos de auditoría.', 80),
  ('users:view',              'Usuarios y Accesos', 'Ver directorio de usuarios',         'Listar usuarios del sistema, su estado y roles asignados.', 90),
  ('users:manage',            'Usuarios y Accesos', 'Gestionar usuarios e invitaciones',  'Agregar usuarios, reenviar correo, cambiar rol y activar/desactivar.', 100),
  ('roles:manage',            'Usuarios y Accesos', 'Gestionar roles y permisos',         'Crear, editar y eliminar roles (grupos de permisos con etiqueta).', 110)
on conflict (key) do update set
  module = excluded.module,
  label = excluded.label,
  description = excluded.description,
  sort_order = excluded.sort_order;

insert into public.roles (slug, label, description, is_system)
values
  ('admin',        'Administrador',          'Acceso total a todos los módulos, usuarios, roles y políticas.', true),
  ('loan_officer', 'Oficial de Operaciones', 'Operación completa de cartera, conciliación bancaria y auditoría.', false),
  ('risk_analyst', 'Analista de Riesgo',     'Consulta y exportación de cartera, lectura de conciliación y auditoría.', false),
  ('agent',        'Agente',                 'Acceso de solo lectura a cartera y conciliación.', false)
on conflict (slug) do update set
  label = excluded.label,
  description = excluded.description,
  is_system = excluded.is_system;

-- Map default role permissions
insert into public.role_permissions (role_id, permission_key)
select r.id, p.key
from public.roles r
cross join public.permissions p
where r.slug = 'admin'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key
from public.roles r
join public.permissions p on p.key in (
  'portfolio:view', 'portfolio:export', 'portfolio:write',
  'recon:view', 'recon:write', 'recon:export',
  'audit:view'
)
where r.slug = 'loan_officer'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key
from public.roles r
join public.permissions p on p.key in (
  'portfolio:view', 'portfolio:export',
  'recon:view',
  'audit:view'
)
where r.slug = 'risk_analyst'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key
from public.roles r
join public.permissions p on p.key in (
  'portfolio:view',
  'recon:view'
)
where r.slug = 'agent'
on conflict do nothing;

-- Backfill operator_allowlist.role_id from legacy enum column
update public.operator_allowlist a
set role_id = r.id
from public.roles r
where r.slug = a.role::text
  and a.role_id is null;

-- Backfill user_roles from existing user_profiles.role
insert into public.user_roles (user_id, role_id)
select up.id, r.id
from public.user_profiles up
join public.roles r on r.slug = up.role::text
on conflict (user_id, role_id) do nothing;

-- =============================================================
-- 4. PBAC Security Definer Functions
-- =============================================================

-- Core permission evaluator used across RLS policies.
-- Real-time DB lookup ensures revoking a permission or disabling a user
-- takes effect immediately without waiting for JWT expiration.
create or replace function public.has_permission(required_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_profiles up
    join public.user_roles ur on ur.user_id = up.id
    join public.role_permissions rp on rp.role_id = ur.role_id
    where up.id = auth.uid()
      and up.status = 'active'
      and rp.permission_key = required_permission
  );
$$;

-- Refactor legacy writer/admin RLS helpers to delegate strictly to permissions.
create or replace function public.is_recon_writer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_permission('recon:write');
$$;

create or replace function public.is_portfolio_writer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_permission('portfolio:write');
$$;

create or replace function public.is_portfolio_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_permission('portfolio:policy:manage');
$$;

-- Service-role-only helper to look up an existing auth.users row by email
-- in O(1) when pre-provisioning a user who previously attempted OAuth login.
create or replace function public.get_auth_user_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = public, auth
as $$
  select id
  from auth.users
  where lower(email) = lower(btrim(p_email))
  limit 1;
$$;

revoke all on function public.get_auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.get_auth_user_id_by_email(text) to service_role;

-- Update user_profiles trigger: keep full_name synced with first_name/last_name,
-- and enforce allowlist check on self-service authenticated inserts while
-- allowing service_role provisioning from the Users module.
create or replace function public.set_user_profile_role_from_allowlist()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  allowed_role operator_role;
begin
  -- Keep full_name synchronized when first_name/last_name are provided
  if (new.first_name is not null or new.last_name is not null)
     and (new.full_name is null or btrim(new.full_name) = '') then
    new.full_name := nullif(btrim(concat_ws(' ', new.first_name, new.last_name)), '');
  end if;

  -- Only enforce legacy allowlist lookup for non-service-role API inserts
  if current_user <> 'postgres' and coalesce(auth.role(), '') <> 'service_role' then
    select role into allowed_role
    from public.operator_allowlist
    where lower(email) = lower(new.email);

    if allowed_role is null then
      raise exception 'email % is not on the operator allowlist', new.email
        using errcode = '42501';
    end if;

    new.role := allowed_role;
  end if;

  return new;
end;
$$;

-- =============================================================
-- 5. Enable RLS & Policies on PBAC + Existing Tables
-- =============================================================

alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.user_roles enable row level security;

-- permissions (read-only catalog for active operators)
drop policy if exists permissions_select_operators on public.permissions;
create policy permissions_select_operators
on public.permissions for select to authenticated
using (public.is_active_operator());

-- roles
drop policy if exists roles_select_operators on public.roles;
create policy roles_select_operators
on public.roles for select to authenticated
using (public.is_active_operator());

drop policy if exists roles_write_managers on public.roles;
create policy roles_write_managers
on public.roles for all to authenticated
using (public.has_permission('roles:manage'))
with check (public.has_permission('roles:manage'));

-- role_permissions
drop policy if exists role_permissions_select_operators on public.role_permissions;
create policy role_permissions_select_operators
on public.role_permissions for select to authenticated
using (public.is_active_operator());

drop policy if exists role_permissions_write_managers on public.role_permissions;
create policy role_permissions_write_managers
on public.role_permissions for all to authenticated
using (public.has_permission('roles:manage'))
with check (public.has_permission('roles:manage'));

-- user_roles
drop policy if exists user_roles_select_self_or_viewers on public.user_roles;
create policy user_roles_select_self_or_viewers
on public.user_roles for select to authenticated
using (
  user_id = auth.uid()
  or public.has_permission('users:view')
  or public.has_permission('users:manage')
);

drop policy if exists user_roles_write_managers on public.user_roles;
create policy user_roles_write_managers
on public.user_roles for all to authenticated
using (public.has_permission('users:manage'))
with check (public.has_permission('users:manage'));

-- user_profiles: allow active operators to read directory (used for actor names
-- in recon uploads / audit logs and users directory), and allow users:manage
-- to manage profiles.
drop policy if exists user_profiles_select_operators on public.user_profiles;
create policy user_profiles_select_operators
on public.user_profiles for select to authenticated
using (public.is_active_operator());

drop policy if exists user_profiles_manage_users on public.user_profiles;
create policy user_profiles_manage_users
on public.user_profiles for all to authenticated
using (public.has_permission('users:manage'))
with check (public.has_permission('users:manage'));

-- audit_events: require audit:view permission for reading
drop policy if exists audit_events_select_operators on public.audit_events;
create policy audit_events_select_operators
on public.audit_events for select to authenticated
using (public.has_permission('audit:view'));

-- Portfolio tables: gate SELECT strictly on portfolio:view
drop policy if exists portfolio_entities_select_operators on public.portfolio_entities;
create policy portfolio_entities_select_operators
on public.portfolio_entities for select to authenticated
using (public.has_permission('portfolio:view'));

drop policy if exists portfolio_policy_select_operators on public.portfolio_policy;
create policy portfolio_policy_select_operators
on public.portfolio_policy for select to authenticated
using (public.has_permission('portfolio:view'));

drop policy if exists portfolio_snapshots_select_operators on public.portfolio_snapshots;
create policy portfolio_snapshots_select_operators
on public.portfolio_snapshots for select to authenticated
using (public.has_permission('portfolio:view'));

drop policy if exists portfolio_loans_select_operators on public.portfolio_loans;
create policy portfolio_loans_select_operators
on public.portfolio_loans for select to authenticated
using (public.has_permission('portfolio:view'));

drop policy if exists portfolio_loan_repayments_select_operators on public.portfolio_loan_repayments;
create policy portfolio_loan_repayments_select_operators
on public.portfolio_loan_repayments for select to authenticated
using (public.has_permission('portfolio:view'));

drop policy if exists portfolio_ingest_batches_select_operators on public.portfolio_ingest_batches;
create policy portfolio_ingest_batches_select_operators
on public.portfolio_ingest_batches for select to authenticated
using (public.has_permission('portfolio:view'));

-- Recon tables & storage: gate SELECT strictly on recon:view
drop policy if exists bank_accounts_select_operators on public.bank_accounts;
create policy bank_accounts_select_operators
on public.bank_accounts for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_uploads_select_operators on public.recon_uploads;
create policy recon_uploads_select_operators
on public.recon_uploads for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_transactions_select_operators on public.recon_transactions;
create policy recon_transactions_select_operators
on public.recon_transactions for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_links_select_operators on public.recon_links;
create policy recon_links_select_operators
on public.recon_links for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_manual_actions_select_operators on public.recon_manual_actions;
create policy recon_manual_actions_select_operators
on public.recon_manual_actions for select to authenticated
using (public.has_permission('recon:view') or public.has_permission('audit:view'));

drop policy if exists recon_manual_actions_insert_self on public.recon_manual_actions;
create policy recon_manual_actions_insert_self
on public.recon_manual_actions for insert to authenticated
with check (public.has_permission('recon:write') and acted_by = auth.uid());

drop policy if exists name_aliases_select_operators on public.name_aliases;
create policy name_aliases_select_operators
on public.name_aliases for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_batches_select_operators on public.recon_bg_batches;
create policy recon_bg_batches_select_operators
on public.recon_bg_batches for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_yappy_batches_select_operators on public.recon_bg_yappy_batches;
create policy recon_bg_yappy_batches_select_operators
on public.recon_bg_yappy_batches for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_yappy_lines_select_operators on public.recon_bg_yappy_lines;
create policy recon_bg_yappy_lines_select_operators
on public.recon_bg_yappy_lines for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_coverage_select_operators on public.recon_bg_coverage;
create policy recon_bg_coverage_select_operators
on public.recon_bg_coverage for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_pending_tasks_select_operators on public.recon_bg_pending_tasks;
create policy recon_bg_pending_tasks_select_operators
on public.recon_bg_pending_tasks for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_bg_audit_alerts_select_operators on public.recon_bg_audit_alerts;
create policy recon_bg_audit_alerts_select_operators
on public.recon_bg_audit_alerts for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists recon_manual_assignments_select_operators on public.recon_manual_assignments;
create policy recon_manual_assignments_select_operators
on public.recon_manual_assignments for select to authenticated
using (public.has_permission('recon:view'));

drop policy if exists "recon_statements_select_operators" on storage.objects;
create policy "recon_statements_select_operators"
on storage.objects for select to authenticated
using (bucket_id = 'recon-statements' and public.has_permission('recon:view'));

-- Grant privileges on new tables & functions to authenticated and service_role
grant select, insert, update, delete on public.permissions, public.roles, public.role_permissions, public.user_roles to authenticated, service_role;
grant execute on function public.has_permission(text) to authenticated, service_role;
