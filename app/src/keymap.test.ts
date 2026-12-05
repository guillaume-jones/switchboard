import { expect, test } from 'vitest'
import type { Binding, Size } from './bridge'
import {
  cardAction,
  eventKey,
  groupBindings,
  matchBindings,
  normalizeKey,
  parse,
  namesRegion,
  variable,
  type Frame,
} from './keymap'

const frame = (card: string, vars: Record<string, unknown> = {}, size: Size = 'full'): Frame => ({ card, size, vars })
const stack = [
  frame('Root'),
  frame('Boards', { board: 'main' }),
  frame('WorkstreamView', { selected: 'ws:1' }),
  frame('PRList', { selected: 'prs:4812' }, 'compact'),
]
const at = (src: string, i = stack.length - 1) => parse(src)(stack, i)

test('predicate operators', () => {
  expect(at('card:PRList')).toBe(true)
  expect(at('card:Boards')).toBe(false)
  expect(at('card:Boards', 1)).toBe(true)
  expect(at('card:PRList && selected')).toBe(true)
  expect(at('card:PRList && missing')).toBe(false)
  expect(at('card:Nope || card:PRList')).toBe(true)
  expect(at('!card:Nope && !missing')).toBe(true)
  expect(at('!(card:PRList || card:Nope)')).toBe(false)
  expect(at('card:Boards > card:PRList')).toBe(true)
  expect(at('card:Root > card:WorkstreamView > card:PRList')).toBe(true)
  expect(at('card:PRList > card:Boards')).toBe(false)
  expect(at('card:Boards > card:PRList && focused')).toBe(true)
  expect(at('card:Boards > card:Nope || card:PRList')).toBe(true)
  expect(at('focused', 2)).toBe(false)
})

test('predicate syntax errors', () => {
  for (const bad of ['', 'a &&', '(a', 'a b', '&& a', 'a > > b', 'a)']) expect(() => parse(bad), bad).toThrow()
})

test('variables: nearest wins, explicit form, reserved', () => {
  expect(variable(stack, 3, 'selected')).toBe('prs:4812')
  expect(variable(stack, 2, 'selected')).toBe('ws:1')
  expect(variable(stack, 3, 'WorkstreamView.selected')).toBe('ws:1')
  expect(variable(stack, 3, 'Boards.selected')).toBeUndefined()
  expect(variable(stack, 3, 'board')).toBe('main')
  expect(variable(stack, 3, 'size')).toBe('compact')
  expect(variable(stack, 3, 'Boards.size')).toBe('full')
  expect(variable(stack, 3, 'focused')).toBe(true)
  expect(variable(stack, 3, 'Boards.focused')).toBe(false)
  expect(variable([frame('A', { x: null }), frame('B', { x: undefined })], 1, 'x')).toBeUndefined()
})

const keymap: Binding[] = [
  { key: 'cmd-k', command: 'palette.open' },
  { key: 'f', command: 'global.f' },
  { key: 'f', context: 'card:Boards', command: 'boards.f' },
  {
    key: 'f',
    context: 'card:PRList && selected',
    command: 'prs.fix-ci',
    args: { pr: '{selected}', note: 'in {Boards.board}', n: 3 },
  },
  { key: 'g', context: 'card:PRList', command: 'prs.g', args: { x: '{nothing}' } },
  { key: 'g', context: 'card:Boards', command: 'boards.g' },
  { key: 'h', context: 'card:Boards', command: 'first' },
  { key: 'h', context: 'card:Boards', command: 'second' },
  { key: 'u', context: 'card:Boards', write: 'ui.u' },
  { key: 'u', context: 'card:PRList', command: null },
]
const byKey = groupBindings(keymap, b => normalizeKey(b.key))
const win = (key: string, s = stack) => matchBindings(byKey.get(key) ?? [], s).find(h => !h.missing.length)

test('innermost match wins, args filled at keypress', () => {
  const hit = win('f')!
  expect(hit.binding.command).toBe('prs.fix-ci')
  expect(hit.depth).toBe(3)
  expect(hit.args).toEqual({ pr: 'prs:4812', note: 'in main', n: 3 })
  stack[3].vars.selected = 'prs:1'
  expect(win('f')!.args.pr).toBe('prs:1')
  stack[3].vars.selected = 'prs:4812'
  expect(win('f', stack.slice(0, 2))!.binding.command).toBe('boards.f')
  expect(win('f', [])!.binding.command).toBe('global.f')
})

test('missing variable disables the binding; null unbinds; later wins at equal depth', () => {
  const g = matchBindings(byKey.get('g')!, stack)
  expect(g[0].missing).toEqual(['nothing'])
  expect(win('g')!.binding.command).toBe('boards.g')
  expect(win('u')!.binding.command).toBeNull()
  expect(win('u', stack.slice(0, 3))!.binding.write).toBe('ui.u')
  expect(win('h')!.binding.command).toBe('second')
  expect(win('z')).toBeUndefined()
})

test('actions: nearest registered wins, explicit form, unregistered is missing', () => {
  const calls: string[] = []
  const handler = (name: string) => () => void calls.push(name)
  const frames: Frame[] = [
    { ...frame('shell/Boards'), actions: { find: handler('boards.find') } },
    { ...frame('Transcript'), actions: { find: handler('transcript.find'), send: handler('send') } },
    frame('Terminal'),
  ]
  cardAction(frames, 2, 'find')?.({})
  cardAction(frames, 2, 'shell/Boards.find')?.({})
  expect(calls).toEqual(['transcript.find', 'boards.find'])
  expect(cardAction(frames, 2, 'Boards.find')).toBeUndefined()
  expect(cardAction(frames, 0, 'send')).toBeUndefined()
  const bindings: Binding[] = [
    { key: 'cmd-enter', context: 'card:Transcript', action: 'save' },
    { key: 'cmd-enter', context: 'card:Transcript', action: 'send' },
  ]
  const hits = matchBindings(bindings, frames)
  expect(hits.map(h => h.missing)).toEqual([[], ['save']])
  expect(hits.find(h => !h.missing.length)?.handler).toBe(frames[1].actions!.send)
})

test('regions: matched by region:, skipped by card: and focused, and let a binding take typed keys', () => {
  const frames: Frame[] = [frame('Transcript'), { ...frame('composer', { draft: 'x' }), region: true }]
  expect(parse('card:Transcript > region:composer')(frames, 1)).toBe(true)
  expect(parse('card:composer')(frames, 1)).toBe(false)
  expect(parse('region:Transcript')(frames, 0)).toBe(false)
  expect(variable(frames, 0, 'focused')).toBe(true)
  expect(variable(frames, 1, 'focused')).toBe(false)
  expect(variable(frames, 1, 'draft')).toBe('x')
  expect(namesRegion({ key: 'enter', context: 'card:Transcript > region:composer' })).toBe(true)
  expect(namesRegion({ key: 'enter', context: 'card:Transcript && focused' })).toBe(false)
  expect(namesRegion({ key: 'enter' })).toBe(false)
})

test('key names', () => {
  expect(normalizeKey('Cmd-K')).toBe('cmd-k')
  expect(normalizeKey('shift-cmd-]')).toBe('shift-cmd-]')
  expect(normalizeKey('cmd-shift-]')).toBe('shift-cmd-]')
  expect(normalizeKey('cmd--')).toBe('cmd--')
  expect(normalizeKey('')).toBe('')
  const ev = (init: Partial<KeyboardEvent>) =>
    ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: '', key: '', ...init }) as KeyboardEvent
  expect(eventKey(ev({ metaKey: true, code: 'KeyK', key: 'k' }))).toBe('cmd-k')
  expect(eventKey(ev({ altKey: true, code: 'KeyF', key: 'ƒ' }))).toBe('alt-f')
  expect(eventKey(ev({ shiftKey: true, code: 'KeyF', key: 'F' }))).toBe('shift-f')
  expect(eventKey(ev({ shiftKey: true, code: 'Slash', key: '?' }))).toBe('?')
  expect(eventKey(ev({ metaKey: true, code: 'BracketRight', key: ']' }))).toBe('cmd-]')
  expect(eventKey(ev({ shiftKey: true, code: 'Enter', key: 'Enter' }))).toBe('shift-enter')
  const click = (init: Partial<MouseEvent>) =>
    ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, button: 0, ...init }) as MouseEvent
  expect(eventKey(click({ button: 3 }))).toBe('mouse-back')
  expect(eventKey(click({ button: 4, metaKey: true }))).toBe('cmd-mouse-forward')
  expect(eventKey(click({ button: 0, metaKey: true }))).toBe('')
})
