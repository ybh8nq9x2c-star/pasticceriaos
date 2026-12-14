// Il messaggio e il suo vincolo di visibilità vengono salvati insieme, prima della consegna.
// Leggere il solo argomento della conversazione perderebbe il vincolo al messaggio successivo.
export type AnalyticsAudience = 'owner' | 'member';

export function analyticsAudience(reply?: readonly unknown[] | null): AnalyticsAudience | null {
  let audience: AnalyticsAudience | null = null;
  for (const m of reply ?? []) {
    if (!m || typeof m !== 'object' || !('analyticsAudience' in m)) continue;
    if (m.analyticsAudience !== 'member') return 'owner';
    audience = 'member';
  }
  return audience;
}

export function analyticsAllowed(audience: AnalyticsAudience, role: string | null, channel: string): boolean {
  if (channel !== 'web' && channel !== 'telegram') return false;
  return role === 'owner' || (audience === 'member' && (role === 'baker' || role === 'viewer'));
}
