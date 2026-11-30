export default function UsersLoading() {
  return (
    <div className="min-h-screen bg-bg-base p-8 lg:p-10">
      <div className="mx-auto max-w-6xl animate-pulse space-y-6">
        <div className="h-8 w-64 rounded bg-bg-surface" />
        <div className="h-44 rounded-lg border border-border-subtle bg-bg-surface" />
        <div className="h-72 rounded-lg border border-border-subtle bg-bg-surface" />
      </div>
    </div>
  );
}
