export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function PlayerMonogram({
  name,
  tone = 'ind',
  size = 'sm',
}: {
  name: string;
  tone?: 'ind' | 'aus' | 'gold' | 'silver' | 'bronze' | 'fan';
  size?: 'sm' | 'md';
}) {
  const bg =
    tone === 'ind'
      ? 'bg-[#1d4ed8]/85 text-white border-white/55'
      : tone === 'aus'
        ? 'bg-[#d97706]/90 text-[#0b1912] border-white/55'
        : tone === 'gold'
          ? 'bg-[#ffd166] text-[#0b1912] border-white/80'
          : tone === 'silver'
            ? 'bg-[#e2e8f0] text-[#0f172a] border-white/80'
            : tone === 'bronze'
              ? 'bg-[#d97706] text-white border-white/70'
              : 'bg-white/15 text-white border-white/40';

  const dim = size === 'md' ? 'h-11 w-11 text-sm' : 'h-8 w-8 text-xs';

  return (
    <span
      aria-hidden
      style={{ textShadow: 'none' }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border font-extrabold tracking-tight select-none ${dim} ${bg}`}
    >
      {getInitials(name)}
    </span>
  );
}
