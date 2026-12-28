import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { microphone, pty, run, useQuery } from 'switchboard'
import { useMobile } from 'base/lib/theme'
import { Icon } from 'base/lib/icons'

const RATE = 16000
/** The level ring brightens from a quiet room to loud speech. */
const QUIET_DB = -50
const LOUD_DB = -8
/** How far the ring may dim per 10 ms. It brightens at once, and falling slower keeps it from flickering. */
const FALL = 0.04
/** The mean square below which the microphone is still warming up: any real microphone hisses louder than -90 dB. */
const SILENCE = 1e-9
/**
 * Posts 16-bit samples about every 0.1 s, and what is left, then null, when asked to flush. Also posts their mean
 * square as a number every 10 ms, for the level ring.
 */
const WORKLET = `registerProcessor('pcm', class extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Int16Array(1600)
    this.length = 0
    this.power = 0
    this.measured = 0
    this.port.onmessage = () => {
      this.post()
      this.port.postMessage(null)
    }
  }
  post() {
    if (this.length) this.port.postMessage(this.samples.slice(0, this.length))
    this.length = 0
  }
  process([[channel]]) {
    for (const x of channel ?? []) {
      this.samples[this.length++] = Math.max(-1, Math.min(1, x)) * 32767
      if (this.length === this.samples.length) this.post()
      this.power += x * x
      if (++this.measured === 160) {
        this.port.postMessage(this.power / this.measured)
        this.power = this.measured = 0
      }
    }
    return true
  }
})`

type Phase = 'idle' | 'starting' | 'recording' | 'transcribing'
type Run = { state: string; summary: string | null }
/** Inserts dictated text, returning what takes it back out. */
type Insert = (text: string) => () => void

/**
 * Puts speech at the caret of `box`, else at the end, spaced and cased to fit the text around it. The returned undo
 * leaves it alone if it was edited since. May be called after the box moved on to another text, whose caret says
 * nothing about this one.
 */
export const speechInserter =
  (
    box: RefObject<HTMLTextAreaElement | null>,
    setText: (change: (current: string) => string) => void,
    mobile: boolean,
  ): Insert =>
  speech => {
    let end: number | undefined
    let at = 0
    let inserted = ''
    let replaced = ''
    const top = box.current?.scrollTop ?? 0
    setText(current => {
      const el = box.current?.value === current ? box.current : null
      const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [current.length, current.length]
      const before = current.slice(0, from)
      const lead = /\S$/.test(before) ? ' ' : ''
      const midSentence = !/(^|[.!?…]["'”’)\]]*)\s*$|\n\s*$/.test(before)
      const text = midSentence ? speech.replace(/^(?!I\b)[A-Z](?![A-Z])/, c => c.toLowerCase()) : speech
      at = from
      inserted = lead + text + (/^\S/.test(current.slice(to)) ? ' ' : '')
      replaced = current.slice(from, to)
      if (el) end = from + lead.length + speech.length
      return current.slice(0, from) + inserted + current.slice(to)
    })
    requestAnimationFrame(() => {
      const el = box.current
      // Selecting in an unfocused box would open the phone's keyboard.
      if (!el || end === undefined) return
      // WebKit scrolls the box back to the top when its value is replaced.
      el.scrollTop = end === el.value.length ? el.scrollHeight : top
      if (!mobile || document.activeElement === el) el.setSelectionRange(end, end)
    })
    return () =>
      setText(current => {
        const found = current.startsWith(inserted, at) ? at : current.lastIndexOf(inserted)
        return found < 0 ? current : current.slice(0, found) + replaced + current.slice(found + inserted.length)
      })
  }

/**
 * The text box ⌥Space is for: the one recording, else the one being typed in, else the one in the card holding
 * focus, else the one in the focused card, else the only one on screen.
 */
function hotkeyTarget(target: EventTarget | null) {
  const buttons = [...document.querySelectorAll<HTMLElement>('.dictation')].filter(b => b.getClientRects().length)
  const recording = buttons.find(b => ['starting', 'recording'].includes(b.dataset.phase!))
  if (recording) return recording
  const focus = target instanceof Element ? target : null
  return (
    focus?.closest('.dictation-field')?.querySelector('.dictation') ??
    buttons.find(b => b.closest('.slot')?.contains(focus)) ??
    buttons.find(b => b.closest('.slot.focused')) ??
    (buttons.length === 1 ? buttons[0] : undefined)
  )
}

const toggles = new WeakMap<Element, () => void>()
/** The `dictate` action: toggles dictation in the message box ⌥Space is for (see `hotkeyTarget`), ignoring key repeats. */
export const dictateHotkey = (_: unknown, event?: KeyboardEvent | MouseEvent) => {
  if (event instanceof KeyboardEvent && event.repeat) return
  const target = hotkeyTarget(document.activeElement)
  if (target) toggles.get(target)?.()
}

let cancelActive: (() => void) | undefined
const cancelListeners = new Set<() => void>()
const setCancelActive = (cancel: (() => void) | undefined) => {
  cancelActive = cancel
  cancelListeners.forEach(listener => listener())
}
const subscribeCancel = (listener: () => void) => {
  cancelListeners.add(listener)
  return () => void cancelListeners.delete(listener)
}
const getCancel = () => cancelActive
/** Cancels the dictation under way in this card, discarding it like its Cancel button; undefined while there is none. */
export const useCancelDictation = () => useSyncExternalStore(subscribeCancel, getCancel)

/** Whether the chat around a `DictateButton` is archived, which finishes its recording. */
export const ChatArchived = createContext(false)

/** How loud a mean square is, from 0 to 1. */
function loudness(power: number) {
  const db = 10 * Math.log10(power)
  return Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB)))
}

/**
 * Resolves once animations begun now are under way, after which they run without the main thread, or soon if no frames
 * are being drawn.
 */
const animationsStarted = () =>
  new Promise<void>(resolve => {
    setTimeout(resolve, 150)
    requestAnimationFrame(async () => {
      await Promise.allSettled(document.getAnimations().map(animation => animation.ready))
      requestAnimationFrame(() => setTimeout(resolve))
    })
  })

/**
 * Streams the microphone to a `voice.listen` run, calling `insert` with each stretch of speech as it is transcribed,
 * `onLevel` as its loudness changes, `onListening` once the microphone gives sound, `onStop` once recording stops and `onEnd` once there is no more, after `onMissing` if it isn't installed.
 * `cancel` takes back what was inserted. Must be called from a tap or key, or iOS keeps the audio context suspended.
 */
function dictate(
  insert: Insert,
  onLevel: (level: number) => void,
  onListening: () => void,
  onStop: () => void,
  onMissing: () => void,
  onEnd: (error?: Error) => void,
) {
  // On the desktop the app captures the microphone itself, which starts at once.
  const context = microphone ? undefined : new AudioContext({ sampleRate: RATE })
  void context?.resume()
  let native: { stop: () => void } | undefined
  let stream: MediaStream | undefined
  let node: AudioWorkletNode | undefined
  let terminal: ReturnType<typeof pty> | undefined
  let ready = false
  let listening = false
  let stopping = false
  let muted = false
  let finished = false
  let ended = false
  let timeout = 0
  let level = 0
  const unsent: string[] = []
  const undos: (() => void)[] = []

  const send = (line: string) => {
    if (ready) terminal?.write(`${line}\n`)
    else unsent.push(line)
  }
  const measure = (power: number) => {
    if (!listening && !stopping && power > SILENCE) {
      listening = true
      onListening()
    }
    level = Math.max(loudness(power), level - FALL)
    if (!stopping) onLevel(level)
  }
  const hear = (samples: Int16Array) => {
    if (muted) return
    send(btoa(String.fromCharCode(...new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength))))
  }
  const mute = () => {
    muted = true
    onLevel(0)
  }
  const release = () => {
    mute()
    native?.stop()
    if (!context) return
    // Like starting it, stopping the microphone can freeze iOS for a moment, so the buttons start moving first.
    void animationsStarted().then(() => {
      stream?.getTracks().forEach(track => track.stop())
      if (context.state !== 'closed') void context.close()
    })
  }
  const end = (error?: Error) => {
    if (ended) return
    ended = true
    clearTimeout(timeout)
    release()
    // The run exits on `q`, which closes the terminal; closing it here could drop the `q`.
    terminal?.write('q\n')
    onEnd(error)
  }
  const finish = () => {
    if (finished || ended) return
    finished = true
    clearTimeout(timeout)
    // The microphone is only stopped by `end`, as the freeze would stutter the spinner.
    mute()
    send('.')
  }
  const stop = () => {
    if (stopping || ended) return
    stopping = true
    onStop()
    if (!native && !node) return end()
    timeout = window.setTimeout(finish, 500)
    if (native) native.stop()
    else node!.port.postMessage('flush')
  }
  const cancel = () => {
    if (ended) return
    end()
    undos.reverse().forEach(undo => undo())
  }

  const attach = (id: string) => {
    const decoder = new TextDecoder()
    let output = ''
    terminal = pty(id, {
      // Cancelled before it could be told to exit, which would hold the model in memory until it is hung up.
      open: () => ended && terminal?.write('q\n'),
      data: bytes => {
        const lines = (output + decoder.decode(bytes, { stream: true })).split('\n')
        output = lines.pop()!
        for (const line of lines) {
          if (ended || !line.startsWith('{')) continue
          const message: { ready?: true; install?: true; text?: string; done?: true; error?: string } = JSON.parse(line)
          if (message.ready) {
            ready = true
            unsent.splice(0).forEach(send)
          }
          if (message.text) undos.push(insert(message.text))
          if (message.install) {
            onMissing()
            end()
          }
          if (message.error) end(new Error(message.error))
          if (message.done) end()
        }
      },
      close: error => end(error ?? new Error('Dictation stopped before it finished')),
    })
  }

  const listenNatively = (open: NonNullable<typeof microphone>) => {
    native = open({
      data: samples => {
        if (ended) return
        for (let i = 0; i < samples.length; i += 160) {
          const block = samples.subarray(i, i + 160)
          measure(block.reduce((sum, x) => sum + (x / 32768) ** 2, 0) / block.length)
        }
        hear(samples)
      },
      close: error => (error ? end(error) : finish()),
    })
  }

  const listenInPage = async (context: AudioContext) => {
    if (!navigator.mediaDevices) throw new Error('This app has no microphone access')
    await animationsStarted()
    if (ended) return
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
    if (ended) return release()
    const module = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(module).finally(() => URL.revokeObjectURL(module))
    if (ended) return release()
    node = new AudioWorkletNode(context, 'pcm')
    node.port.onmessage = ({ data }: MessageEvent<Int16Array | number | null>) => {
      if (ended) return
      if (data === null) return finish()
      if (typeof data === 'number') return measure(data)
      hear(data)
    }
    context.createMediaStreamSource(stream).connect(node).connect(context.destination)
    stream.getTracks().forEach(track => track.addEventListener('ended', stop))
  }

  // Whisper loads while the microphone opens; what is heard meanwhile waits in `unsent`.
  run('voice.listen').then(attach, end)
  if (context) listenInPage(context).catch(end)
  else listenNatively(microphone!)
  return { stop, cancel }
}

/**
 * A microphone button, also ⌥Space (see `hotkeyTarget`), that dictates with `insert`. While it does, it becomes Stop,
 * ringed by the live volume, and a Cancel button slides out beside it. Until dictation is installed, a press offers to
 * install it (`voice.install`). It finishes the recording when unmounted.
 */
export function DictateButton({
  insert,
  onActive,
  onError,
}: {
  insert: Insert
  onActive?: (active: boolean) => void
  onError: (message: string) => void
}) {
  const [phase, setPhase] = useState<Phase>('idle')
  const session = useRef<ReturnType<typeof dictate>>(undefined)
  const ring = useRef<HTMLSpanElement>(null)
  const meter = useRef({ level: 0, frame: 0 }).current
  const root = useRef<HTMLSpanElement>(null)
  const mobile = useMobile()
  const [installId, setInstallId] = useState('')
  const [offered, setOffered] = useState(false)
  const ownInstall = useQuery<Run>('core_runs', { id: installId })?.[0]
  const installs = useQuery<Run>('core_runs', { command: 'voice.install', state: 'running' })
  const installing =
    !!installs?.length || (!!installId && (!ownInstall || ['queued', 'running'].includes(ownInstall.state)))
  useEffect(() => {
    if (!installId || !ownInstall || !['failure', 'stopped', 'unknown'].includes(ownInstall.state)) return
    setInstallId('')
    onError(ownInstall.summary || 'Installing dictation failed')
  }, [installId, ownInstall?.state])
  const stop = () => session.current?.stop()
  useEffect(() => () => session.current?.stop(), [])
  const archived = useContext(ChatArchived)
  useEffect(() => {
    if (archived) stop()
  }, [archived])
  useEffect(() => {
    if (!['starting', 'recording'].includes(phase) || !mobile) return
    // iOS cuts the microphone in the background.
    const hidden = () => document.hidden && stop()
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [phase, mobile])
  useEffect(() => {
    if (phase === 'idle') return
    const cancel = () => session.current?.cancel()
    setCancelActive(cancel)
    return () => void (cancelActive === cancel && setCancelActive(undefined))
  }, [phase === 'idle'])
  const start = () => {
    setOffered(false)
    onError('')
    try {
      session.current = dictate(
        insert,
        // Once a frame and only the ring's opacity, which WebKit changes without repainting.
        level => {
          meter.level = level
          meter.frame ||= requestAnimationFrame(() => {
            meter.frame = 0
            if (ring.current) ring.current.style.opacity = meter.level.toFixed(2)
          })
        },
        () => setPhase(current => (current === 'starting' ? 'recording' : current)),
        () => setPhase('transcribing'),
        () => setOffered(true),
        error => {
          session.current = undefined
          setPhase('idle')
          onActive?.(false)
          if (error) onError(error.message)
        },
      )
      setPhase('starting')
      onActive?.(true)
    } catch (error) {
      onError((error as Error).message)
    }
  }
  const shown = phase === 'idle' && installing ? 'installing' : phase
  const toggle = shown === 'idle' ? start : ['starting', 'recording'].includes(shown) ? stop : undefined
  const latestToggle = useRef(toggle)
  latestToggle.current = toggle
  useEffect(() => {
    const element = root.current
    if (!element) return
    toggles.set(element, () => latestToggle.current?.())
    return () => void toggles.delete(element)
  }, [])
  const install = () => {
    setOffered(false)
    run('voice.install').then(setInstallId, (error: Error) => onError(error.message))
  }
  const label = {
    idle: 'Dictate (⌥Space)',
    starting: 'Starting the microphone (⌥Space)',
    recording: 'Stop dictating (⌥Space)',
    transcribing: 'Transcribing',
    installing: 'Installing dictation',
  }[shown]
  return (
    // Keeps the caret, and the phone's keyboard, where they are.
    <span ref={root} className="dictation" data-phase={shown} onMouseDown={e => e.preventDefault()}>
      {shown === 'idle' && offered && (
        <span className="chip dictate-status" role="dialog" aria-label="Install dictation">
          Install dictation (540 MB)?
          <button type="button" className="primary" onClick={install}>
            Install
          </button>
          <button type="button" className="ghost" onClick={() => setOffered(false)}>
            Not now
          </button>
        </span>
      )}
      {shown === 'installing' && (
        <span className="chip dictate-status" role="status">
          Installing dictation (540 MB, a few minutes)…
        </span>
      )}
      <button
        type="button"
        className="ghost icon round dictate-cancel"
        title="Cancel dictation (Esc)"
        aria-label="Cancel dictation"
        onClick={() => session.current?.cancel()}
      >
        <Icon name="x" size={16} />
      </button>
      <button
        type="button"
        className="ghost icon round dictate"
        aria-disabled={!toggle}
        title={label}
        aria-label={label}
        onClick={toggle}
      >
        {['starting', 'transcribing', 'installing'].includes(shown) ? (
          <span className="dictate-spinner" />
        ) : phase === 'recording' ? (
          <>
            <span ref={ring} className="dictate-ring" />
            <Icon name="square-fill" size={14} />
          </>
        ) : (
          <MicIcon />
        )}
      </button>
    </span>
  )
}

function MicIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
    </svg>
  )
}
