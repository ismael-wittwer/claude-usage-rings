import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Day, Share, Usage, View } from '../types'

const PANE = 'usage-rings'
const STALE = 300 // seconds before the collector runs again
const view = atom({ plugin: 'usage-rings', key: 'view' } as const, { data: null, note: 'Reading…' } as View, {
  shape: 'view-1',
})

let busy = false

// The mod brings collector.py along and keeps the copy in the user folder current.
// usage.db and data.json stay beside that copy, so updating the mod loses nothing.
async function install($: EngineInterface, dir: string) {
  const own = await $.fs.read(`${$.plugin.root}/collector.py`)
  let there = ''
  try {
    there = await $.fs.read(`${dir}/collector.py`)
  } catch {
    // not installed yet
  }
  if (there !== own) await $.fs.write(`${dir}/collector.py`, own)
}

async function refresh($: EngineInterface, force = false) {
  if (busy) return
  busy = true
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    const dir = `${home}/claude-usage-rings`
    const load = async (): Promise<Usage | null> => {
      try {
        return JSON.parse(await $.fs.read(`${dir}/data.json`)) as Usage
      } catch {
        return null
      }
    }
    let data = await load()
    let note = ''
    if (force || !data?.days || Date.now() / 1000 - data.generated > STALE) {
      await update($, view, () => ({ data, note: 'Updating…' }))
      note = 'Could not run the collector. It needs Python 3.'
      await install($, dir)
      for (const python of [['python'], ['py', '-3'], ['python3']]) {
        try {
          const ran = await $.process.run([...python, `${dir}/collector.py`, ...(force ? ['--force'] : [])], {
            cwd: dir,
            timeoutMs: 600000,
          })
          if (ran.exitCode === 0) {
            note = ''
            break
          }
        } catch {
          // this Python is not here; try the next
        }
      }
      data = await load()
    }
    await update($, view, () => ({ data, note: note || data?.error || '' }))
  } finally {
    busy = false
  }
}

function ring(share: number, gone?: number): string {
  const arc = (r: number, f: number, color: string, width: number) =>
    f <= 0
      ? ''
      : `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.min(f, 1) * 100} 100" transform="rotate(-90 50 50)"/>`
  const track = (r: number, width: number) =>
    `<circle cx="50" cy="50" r="${r}" fill="none" stroke="#888888" stroke-opacity="0.22" stroke-width="${width}"/>`
  const clock = gone === undefined ? '' : track(47, 4) + arc(47, gone, '#8a919c', 4)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${clock}${track(37, 11)}` +
    `${arc(37, share, share >= 1 ? '#e3a02c' : '#3987e5', 11)}${arc(27, share - 1, '#ea6262', 6)}` +
    // The main ring, the one with the day around it, carries its figure.
    (gone === undefined
      ? ''
      : `<text x="50" y="57" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="20" font-weight="700" fill="${share >= 1 ? '#e3a02c' : '#3987e5'}">${Math.round(share * 100)}%</text>`) +
    '</svg>'
  )
}

const shareOf = (day: Day) => (day.ration > 0.05 ? day.used / day.ration : day.used > 0 ? 2 : 0)
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const two = (n: number) => String(n).padStart(2, '0')
const when = (t: number) => {
  const d = new Date(t * 1000)
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()}, ${two(d.getHours())}:${two(d.getMinutes())}`
}

const W = 340
const svg = (height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Segoe UI, sans-serif" font-size="11">${body}</svg>`
const label = (x: number, y: number, text: string, anchor = 'start') =>
  `<text x="${x}" y="${y}" fill="#8a919c" text-anchor="${anchor}">${text}</text>`
const rule = (x1: number, x2: number, y: number) =>
  `<line x1="${x1}" x2="${x2}" y1="${y}" y2="${y}" stroke="#888888" stroke-opacity="0.25"/>`
const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

// Used so far, an even pace to the reset, and the last 24 hours' speed carried forward.
function paceChart(data: Usage): string {
  const left = 32, right = W - 8, top = 8, bottom = 150
  const max = Math.max(100, data.used)
  const x = (t: number) => left + ((t - data.start) / (data.reset - data.start)) * (right - left)
  const y = (v: number) => bottom - (v / max) * (bottom - top)
  let body = ''
  for (const v of [0, 50, 100]) body += rule(left, right, y(v)) + label(left - 4, y(v) + 4, `${v}%`, 'end')
  for (let i = 0; i <= 7; i++) {
    const day = new Date((data.start + i * 86400) * 1000)
    body += label(x(data.start + i * 86400), 164, String(day.getDate()), i === 7 ? 'end' : 'middle')
  }
  body += `<line x1="${left}" y1="${y(0)}" x2="${right}" y2="${y(100)}" stroke="#8a919c" stroke-width="1.5"/>`
  const points: [number, number][] = [[data.start, 0], ...data.curve]
  const line = points.map(p => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ')
  const last = x(points[points.length - 1]![0])
  body += `<polygon points="${line} ${last},${bottom} ${left},${bottom}" fill="#3987e5" fill-opacity="0.15"/>`
  body += `<polyline points="${line}" fill="none" stroke="#3987e5" stroke-width="2.5"/>`
  const speed = data.speeds[2]
  if (speed && speed.rate > 0 && data.remaining > 0) {
    const t = Math.min(speed.empty ?? data.reset, data.reset)
    const v = Math.min(100, speed.atReset)
    body += `<line x1="${x(data.generated)}" y1="${y(data.used)}" x2="${x(t)}" y2="${y(v)}" stroke="#ea6262" stroke-width="2" stroke-dasharray="6 4"/>`
    body += `<circle cx="${x(t)}" cy="${y(v)}" r="4" fill="#ea6262"/>`
  }
  body += `<circle cx="${x(data.generated)}" cy="${y(data.used)}" r="4" fill="#3987e5"/>`
  return svg(170, body)
}

function hourChart(data: Usage): string {
  const left = 32, right = W - 8, bottom = 90
  const max = Math.max(...data.last48.map(h => h[1]), 0.1)
  const width = (right - left) / data.last48.length
  let body = ''
  for (const f of [0, 1]) body += rule(left, right, bottom - f * 80) + label(left - 4, bottom - f * 80 + 4, (max * f).toFixed(1), 'end')
  data.last48.forEach(([t, v], i) => {
    const height = (v / max) * 80
    const x = left + i * width
    if (height > 0) body += `<rect x="${(x + 0.5).toFixed(1)}" y="${(bottom - height).toFixed(1)}" width="${(width - 1).toFixed(1)}" height="${height.toFixed(1)}" rx="1.5" fill="#3987e5"/>`
    const hour = new Date(t * 1000).getHours()
    if (hour % 12 === 0) body += label(x + width / 2, 104, `${two(hour)}:00`, 'middle')
  })
  return svg(108, body)
}

function shareChart(rows: Share[]): string {
  const max = Math.max(...rows.map(r => r.pct), 0.001)
  const body = rows
    .map((row, i) => {
      const name = row.name.replace(/^claude-/, '')
      const short = name.length > 20 ? `${name.slice(0, 19)}…` : name
      const y = i * 18
      return `${label(0, y + 12, escape(short))}<rect x="130" y="${y + 3}" width="${Math.max((row.pct / max) * 165, 2).toFixed(1)}" height="10" rx="3" fill="#3987e5"/>${label(W, y + 12, `${row.pct.toFixed(1)}%`, 'end')}`
    })
    .join('')
  return svg(Math.max(rows.length, 1) * 18, body)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // The collector asks `claude -p /usage` from its own folder: stay out of that run.
    if (/claude-usage-rings[\\/]?$/.test(e.cwd)) return next(e)
    await $.command.register({ name: 'usage-rings', description: 'Show the usage rings beside the chat' })
    void $.ui.open({ id: PANE, title: 'Usage rings' })
    void refresh($)
    $.clock.every(60000, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'usage-rings' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Usage rings' })
    void refresh($, true)

    return { text: 'Usage rings opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const Svg = 'Svg' in ui ? ui.Svg : null
    const { data, note } = await read($, view)
    const today = data?.days?.find(day => day.state === 'today')
    if (!data || !today) return <Text dimColor>{note || 'No reading yet.'}</Text>

    // Share of today that has passed; the first and last day of a plan week are part days.
    const now = Date.now() / 1000
    const at = new Date(now * 1000)
    const begin = Math.max(new Date(at).setHours(0, 0, 0, 0) / 1000, data.start)
    const end = Math.min(new Date(at).setHours(24, 0, 0, 0) / 1000, data.reset)
    const gone = Math.min(Math.max((now - begin) / (end - begin), 0), 1)
    const share = shareOf(today)
    const empty = data.speeds[2]?.empty

    return (
      <Box flexDirection="column" alignItems="center">
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" alignItems="center">
        {Svg && (
          <Svg source={ring(share, gone)} alt={`${Math.round(share * 100)}% of today's ration`} width={170} height={170} />
        )}
        <Box flexDirection="column">
          <Text bold>{Math.round(share * 100)}% of today's ration</Text>
          <Text dimColor>Outer ring: {Math.round(gone * 100)}% of the day gone</Text>
        </Box>
        </Box>
        <Box flexDirection="column">
          <Text>
            Week: {Math.round(data.used)}% used, {Math.round(data.remaining)}% left
          </Text>
          <Text color={empty && empty < data.reset ? 'error' : 'success'}>
            {data.remaining <= 0
              ? 'Limit used up'
              : empty && empty < data.reset
                ? `Runs out ${when(empty)}`
                : 'Lasts until the reset'}
          </Text>
          <Text dimColor>Resets {when(data.reset)}</Text>
        </Box>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {data.days!.map(day => {
            const label = WEEKDAYS[new Date(`${day.date}T12:00`).getDay()]!
            const part = day.state === 'planned' ? 0 : shareOf(day)
            return (
              <Box flexDirection="column" alignItems="center">
                {Svg && <Svg source={ring(part)} alt={`${label}: ${Math.round(part * 100)}%`} width={36} height={36} />}
                <Text dimColor={day.state !== 'today'} bold={day.state === 'today'}>
                  {Svg ? label : `${label} ${Math.round(part * 100)}%`}
                </Text>
              </Box>
            )
          })}
        </Box>
        <Box flexDirection="column">
          <Text bold>This week against the limit</Text>
          {Svg && <Svg source={paceChart(data)} width={W} alt={`${Math.round(data.used)}% of the week used`} />}
          <Text dimColor>Blue: used. Grey: even pace. Red dashes: last 24 hours' speed carried on.</Text>
        </Box>
        <Box flexDirection="column">
          <Text bold>Projection</Text>
          {data.speeds.map(speed => (
            <Box flexDirection="column">
              <Text>
                {speed.label}: {speed.rate.toFixed(2)}% per hour
              </Text>
              <Text color={speed.empty && speed.empty < data.reset ? 'error' : 'success'}>
                {data.remaining <= 0
                  ? 'limit used up'
                  : speed.empty && speed.empty < data.reset
                    ? `runs out ${when(speed.empty)}`
                    : `${Math.round(speed.atReset)}% used at the reset`}
              </Text>
            </Box>
          ))}
        </Box>
        {Svg && (
          <Box flexDirection="column">
            <Text bold>Per hour, last 48 hours (% of week)</Text>
            <Svg source={hourChart(data)} width={W} alt="Use per hour over the last 48 hours" />
          </Box>
        )}
        {Svg && (
          <Box flexDirection="column">
            <Text bold>This week by model</Text>
            <Svg source={shareChart(data.models)} width={W} alt="Share of the week by model" />
            <Text bold>This week by project</Text>
            <Svg source={shareChart(data.projects)} width={W} alt="Share of the week by project" />
          </Box>
        )}
        <Box flexDirection="row" gap={1}>
          <Button label="Refresh" onPress={() => void refresh($, true)} />
          <Text dimColor>{note || `read ${when(data.generated)}`}</Text>
        </Box>
      </Box>
      </Box>
    )
  })
}
