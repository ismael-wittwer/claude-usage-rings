import { expect, test } from 'claude-code/testing'

const day = 86400
const now = Date.now() / 1000
const DATA = {
  generated: now, start: now - 3 * day, reset: now + 4 * day, used: 68, remaining: 32,
  days: [{ date: '2026-12-31', state: 'today', ration: 7, used: 0.7 }],
  speeds: ['Last hour', 'Last 6 hours', 'Last 24 hours', 'This week so far'].map(label => ({ label, rate: 1, empty: now + day, atReset: 120 })),
  curve: [[now - day, 40], [now, 68]], last48: [[now - 3600, 0.5], [now, 0.2]],
  models: [{ name: 'claude-opus', pct: 40 }], projects: [{ name: 'a<b', pct: 12 }],
}

test('the panel draws the rings from data.json', async ($, on) => {
  on('command.register', () => ({ value: { command: 'usage-rings' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: 'C:/Users/Test' }))
  on('fs.read', () => ({ value: JSON.stringify(DATA) }))

  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: false })
  await new Promise(resolve => setTimeout(resolve, 100))

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({
      plugin: 'usage-rings', component: 'Pane', requestId: 'usage-rings', surface,
      props: { title: 'Usage rings', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
    })
    expect((await ui.find({ type: 'Text', text: /of today/ }))?.text).toBe('10% of today\'s ration')
    expect(await ui.find({ type: 'Text', text: /Runs out/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Projection/ })).toBeDefined()
    await ui.unmount()
  }
})