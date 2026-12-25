// A dashboard as the server answers it, for the tests.

const NONE = { tooLarge: 0, timeout: 0, github: 0, internal: 0 }

/** The 30 days up to Oct 29, 2026, each with 100 units, 90 launches, 80 ended and no failure. */
export function daysJson() {
  return Array.from({ length: 30 }, (_, index) => ({
    day: new Date(Date.UTC(2026, 8, 30 + index)).toISOString().slice(0, 10),
    units: 100,
    launched: 90,
    ended: 80,
    cpuMs: 1_800_000,
    failures: NONE,
  }))
}

export function analysisJson(id: number, fields: object = {}) {
  return {
    id,
    repo: 'getsentry/sentry',
    sha: '5f1c0de9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3',
    launcher: 'ines-duarte',
    state: 'building',
    stage: 'analyzing',
    failure: null,
    limit: null,
    cost: 1,
    charged: true,
    cancelledBy: null,
    retriedAs: null,
    queuedAt: '2026-10-29T16:09:00Z',
    startedAt: '2026-10-29T16:10:00Z',
    durationMs: 131_000,
    files: null,
    ...fields,
  }
}

/** A calm day. */
export function dashboardJson(fields: object = {}) {
  return {
    at: '2026-10-29T16:12:00Z',
    resetsAt: '2026-10-30T00:00:00Z',
    siteLimit: 200,
    alerts: { stuck: null, failing: null, limitReachedAt: null },
    line: { building: 2, queued: 4, oldestMs: 125_000 },
    active: 58,
    signedUp: 12,
    days: [
      ...daysJson().slice(0, 29),
      {
        day: '2026-10-29',
        units: 143,
        launched: 131,
        ended: 125,
        cpuMs: 2_460_000,
        failures: { tooLarge: 3, timeout: 1, github: 1, internal: 1 },
      },
    ],
    storage: {
      databaseBytes: 1_932_735_283,
      volumeBytes: 5 * 1024 ** 3,
      cities: 2410,
      averageBytes: 757_760,
    },
    latest: [analysisJson(4)],
    ...fields,
  }
}
