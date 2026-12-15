export default function AccountDetailLoading() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="space-y-6 animate-pulse">
        {/* Header */}
        <div className="space-y-2">
          <div className="h-4 w-32 rounded bg-white/10" />
          <div className="h-8 w-64 rounded bg-white/15" />
          <div className="h-4 w-48 rounded bg-white/10" />
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="rounded-xl border border-white/10 bg-white/[0.03] p-5"
            >
              <div className="h-3 w-24 rounded bg-white/10" />
              <div className="mt-3 h-7 w-32 rounded bg-white/15" />
              <div className="mt-2 h-3 w-20 rounded bg-white/10" />
            </div>
          ))}
        </div>

        {/* Filter bar */}
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <div className="flex flex-wrap gap-3">
            <div className="h-9 w-40 rounded-lg bg-white/10" />
            <div className="h-9 w-36 rounded-lg bg-white/10" />
            <div className="h-9 w-36 rounded-lg bg-white/10" />
            <div className="h-9 w-28 rounded-lg bg-white/10" />
          </div>
        </div>

        {/* Table skeleton */}
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <div className="h-5 w-48 rounded bg-white/10" />
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-11 w-full rounded-lg bg-white/[0.04]"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
