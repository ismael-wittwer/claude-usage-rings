export type Day = { date: string; state: 'past' | 'today' | 'planned'; ration: number; used: number }

export type Speed = { label: string; rate: number; empty: number | null; atReset: number }

export type Share = { name: string; pct: number }

export type Usage = {
  generated: number
  error?: string | null
  start: number
  reset: number
  used: number
  remaining: number
  days?: Day[]
  speeds: Speed[]
  curve: [number, number][]
  last48: [number, number][]
  models: Share[]
  projects: Share[]
}

export type View = { data: Usage | null; note: string }

declare module 'claude-code' {
  interface PluginState {
    'usage-rings': { view: Shaped<View> }
  }
}
