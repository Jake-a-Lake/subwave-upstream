export const statsKeys = {
  all: ['stats'] as const,
  rollups: () => ['stats', 'rollups'] as const,
  week: () => ['stats', 'week'] as const,
  listeners: (range: string) => ['stats', 'listeners', range] as const,
  audience: (range: string) => ['stats', 'audience', range] as const,
  connections: () => ['stats', 'connections'] as const,
  listenerHistory: (range: string, search: string) => ['stats', 'listener-history', range, search] as const,
  requestLog: () => ['stats', 'request-log'] as const,
  system: () => ['stats', 'system'] as const,
};
