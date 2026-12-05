import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, convert, downloadUrl, fetchHealth, inspect, uploadFile } from './api'
import type { ConvertOptions, EpubzInfo, Health, Upload } from './types'

type Phase = 'idle' | 'uploading' | 'ready' | 'converting' | 'done'
type Problem = { message: string; detail?: string }
type Engine = 'server' | 'browser'
interface UiResult {
  filename: string
  size: number
  sha256: string | null
  warnings: string[]
  href: string
}

function formatBytes(bytes: number | undefined): string {
  if (bytes == null || Number.isNaN(bytes)) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return unit === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[unit]}`
}

function formatRatio(value: number | null | undefined): string {
  if (value == null || value < 0) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function toProblem(error: unknown): Problem {
  if (error instanceof ApiError) return { message: error.message, detail: error.detail }
  if (error instanceof Error) return { message: error.message }
  return { message: String(error) }
}

export default function App() {
  const [engine, setEngine] = useState<Engine | null>(null)
  const [serverHealth, setServerHealth] = useState<Health | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [upload, setUpload] = useState<Upload | null>(null)
  const [info, setInfo] = useState<EpubzInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [uploadPercent, setUploadPercent] = useState(0)
  const [inspecting, setInspecting] = useState(false)
  const [browserStage, setBrowserStage] = useState('')
  const [result, setResult] = useState<UiResult | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [dragging, setDragging] = useState(false)
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultUrlRef = useRef<string | null>(null)

  const [jxl, setJxl] = useState(true)
  const [jxlLossy, setJxlLossy] = useState(false)
  const [jxlQuality, setJxlQuality] = useState(90)
  const [level, setLevel] = useState(9)
  const [verify, setVerify] = useState(true)
  const [image, setImage] = useState<'png' | 'jpeg' | 'keep'>('png')
  const [jpegQuality, setJpegQuality] = useState(92)

  useEffect(() => {
    let cancelled = false
    fetchHealth(AbortSignal.timeout(2500))
      .then((value) => {
        if (cancelled) return
        if (value.ok) {
          setServerHealth(value)
          setEngine('server')
          setJxl(Boolean(value.tools.cjxl))
        } else {
          setEngine('browser')
          setJxl(true)
        }
      })
      .catch(() => {
        if (cancelled) return
        setEngine('browser')
        setJxl(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const isEpubz = file ? /\.epubz$/i.test(file.name) : false
  const busy = phase === 'uploading' || phase === 'converting'
  const canConvert = Boolean(
    file && engine && !busy && (engine === 'browser' || (upload && serverHealth?.ok)),
  )

  const options: ConvertOptions = useMemo(
    () => ({
      jxl,
      jxlQuality: jxl && jxlLossy ? jxlQuality : null,
      image,
      jpegQuality,
      level,
      verify,
    }),
    [jxl, jxlLossy, jxlQuality, image, jpegQuality, level, verify],
  )

  const commandPreview = useMemo(() => {
    if (!file) return 'epubz pack book.epub book.epubz --jxl --verify'
    if (isEpubz) {
      const output = file.name.replace(/\.epubz$/i, '.epub')
      const policy = image === 'keep' ? '--keep-jxl' : `--image=${image}`
      const quality = image === 'jpeg' ? ` --jpeg-quality=${jpegQuality}` : ''
      return `epubz epub ${file.name} ${output} ${policy}${quality}`
    }
    const output = file.name.replace(/\.(epub|zip)$/i, '.epubz')
    const jxlPart = jxl ? ` --jxl${jxlLossy ? ` --jxl-quality=${jxlQuality}` : ''}` : ''
    return `epubz pack ${file.name} ${output} --level=${level}${jxlPart}${verify ? ' --verify' : ''}`
  }, [file, isEpubz, image, jpegQuality, jxl, jxlLossy, jxlQuality, level, verify])

  async function selectFile(next: File) {
    reset(false)
    if (!/\.(epubz|epub|zip)$/i.test(next.name)) {
      setProblem({
        message: 'Unsupported file',
        detail: 'Choose an .epubz, .epub or .zip file.',
      })
      return
    }
    const activeEngine = engine ?? 'browser'
    if (activeEngine === 'browser' && next.size > 200 * 1024 * 1024) {
      setProblem({
        message: 'File is too large for the in-browser converter',
        detail: 'The browser build works best under 200 MB. Use the optional local CLI server for larger books.',
      })
      return
    }
    setFile(next)
    if (!engine) setEngine(activeEngine)
    setProblem(null)
    try {
      if (activeEngine === 'server') {
        setPhase('uploading')
        setUploadPercent(0)
        const value = await uploadFile(next, setUploadPercent)
        setUpload(value)
        setPhase('ready')
        if (value.kind === 'epubz') {
          setInspecting(true)
          try {
            setInfo(await inspect(value.id))
          } finally {
            setInspecting(false)
          }
        }
      } else {
        setPhase('ready')
        if (/\.epubz$/i.test(next.name)) {
          setInspecting(true)
          setBrowserStage('Reading 7z archive…')
          try {
            const { inspectEpubz } = await import('./engine/epubz')
            setInfo(await inspectEpubz(new Uint8Array(await next.arrayBuffer()), next.name))
          } finally {
            setInspecting(false)
            setBrowserStage('')
          }
        }
      }
    } catch (error) {
      setProblem(toProblem(error))
      setPhase('idle')
    }
  }

  function reset(clearFile = true) {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current)
      resultUrlRef.current = null
    }
    if (clearFile) setFile(null)
    setUpload(null)
    setInfo(null)
    setResult(null)
    setProblem(null)
    setPhase('idle')
    setUploadPercent(0)
    setInspecting(false)
    setBrowserStage('')
    setCopied(false)
  }

  async function startConversion() {
    if (!file || !canConvert) return
    setPhase('converting')
    setProblem(null)
    setResult(null)
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current)
      resultUrlRef.current = null
    }
    try {
      if (engine === 'server' && upload) {
        const value = await convert(upload.id, options)
        setResult({
          filename: value.filename,
          size: value.size,
          sha256: value.sha256,
          warnings: value.warnings,
          href: downloadUrl(value.downloadId!),
        })
      } else {
        setBrowserStage('Preparing…')
        const { convertInBrowser } = await import('./engine/epubz')
        const value = await convertInBrowser(file, options, (stage, detail) => {
          setBrowserStage(detail ? `${stage} · ${detail}` : stage)
        })
        const url = URL.createObjectURL(value.blob)
        resultUrlRef.current = url
        setResult({
          filename: value.filename,
          size: value.size,
          sha256: value.sha256,
          warnings: value.warnings,
          href: url,
        })
        setBrowserStage('')
      }
      setPhase('done')
    } catch (error) {
      setProblem(toProblem(error))
      setBrowserStage('')
      setPhase('ready')
    }
  }

  async function loadSample() {
    try {
      const response = await fetch('sample.epubz')
      if (!response.ok) throw new Error('Sample is unavailable')
      const blob = await response.blob()
      await selectFile(new File([blob], 'sample.epubz', { type: 'application/x-epubz' }))
    } catch (error) {
      setProblem(toProblem(error))
    }
  }

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(commandPreview)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setProblem({ message: 'Could not copy the command' })
    }
  }

  const versionLabel = (serverHealth?.version || 'ready').replace(/^epubz\s+/i, '')
  const statusText =
    engine === null ? 'Checking converter…' : engine === 'server' ? `epubz ${versionLabel} · server` : 'browser engine · offline'
  const jxlReady = engine === 'browser' || Boolean(serverHealth?.tools.cjxl && serverHealth?.tools.djxl)

  return (
    <div className="shell">
      <div className="glow glow-a" />
      <div className="glow glow-b" />

      <header className="topbar">
        <a className="brand" href="/" aria-label="epubz studio home">
          <span className="brand-mark">ez</span>
          <span className="brand-text">
            <strong>epubz studio</strong>
            <small>EPUB in 7z · JPEG XL</small>
          </span>
        </a>
        <div className={`status ${engine ? 'status-ok' : 'status-bad'}`}>
          <span className="dot" />
          <span>{statusText}</span>
          {engine && (
            <span className="tools">
              {engine === 'browser' ? 'JPEG XL WASM' : jxlReady ? 'libjxl ready' : 'libjxl missing'}
            </span>
          )}
        </div>
      </header>

      <main>
        <section className="intro">
          <p className="eyebrow">local converter · no uploads leave your machine</p>
          <h1>
            Pack EPUB into <span className="grad">epubz</span>, or unpack it back.
          </h1>
          <p className="lede">
            epubz is an EPUB publication inside a 7z archive. Images can be JPEG XL, which the
            converter transcodes to PNG or JPEG for ordinary readers. Drag a book in to start.
          </p>
          <div className="chips">
            <span>7z LZMA2</span>
            <span>stored mimetype</span>
            <span>JPEG XL</span>
            <span>lossless round-trip</span>
          </div>
        </section>

        {problem && (
          <div className="banner error">
            <div>
              <strong>{problem.message}</strong>
              {problem.detail && <pre>{problem.detail}</pre>}
            </div>
            <button type="button" className="ghost" onClick={() => setProblem(null)}>
              Dismiss
            </button>
          </div>
        )}

        <div className="grid">
          <div className="column">
            <section className="panel">
              <div className="panel-head">
                <h2>1 · Choose a book</h2>
                {file && (
                  <button type="button" className="ghost" onClick={() => inputRef.current?.click()}>
                    Replace
                  </button>
                )}
              </div>

              <input
                ref={inputRef}
                type="file"
                hidden
                onChange={(event) => {
                  const next = event.target.files?.[0]
                  if (next) void selectFile(next)
                  event.target.value = ''
                }}
              />

              {!file ? (
                <div
                  className={`dropzone ${dragging ? 'dragging' : ''} ${busy ? 'disabled' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => inputRef.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') inputRef.current?.click()
                  }}
                  onDragOver={(event) => {
                    event.preventDefault()
                    setDragging(true)
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault()
                    setDragging(false)
                    const next = event.dataTransfer.files?.[0]
                    if (next) void selectFile(next)
                  }}
                >
                  <div className="drop-icon">⇄</div>
                  <p className="drop-title">Drop an .epub or .epubz here</p>
                  <p className="drop-sub">or click to browse · up to 512 MB</p>
                  <div className="drop-actions">
                    <button type="button" className="primary small" onClick={(event) => { event.stopPropagation(); inputRef.current?.click() }}>
                      Choose file
                    </button>
                    <button type="button" className="ghost" onClick={(event) => { event.stopPropagation(); void loadSample() }}>
                      Load sample
                    </button>
                  </div>
                </div>
              ) : (
                <div className="file-card">
                  <div className="file-icon">{isEpubz ? '7z' : 'EPUB'}</div>
                  <div className="file-meta">
                    <strong title={file.name}>{file.name}</strong>
                    <span>
                      {formatBytes(upload?.size ?? file.size)} · {isEpubz ? 'epubz → epub' : 'epub → epubz'}
                    </span>
                    {phase === 'uploading' && (
                      <div className="progress" aria-label="Upload progress">
                        <span style={{ width: `${uploadPercent}%` }} />
                      </div>
                    )}
                  </div>
                  <button type="button" className="ghost" onClick={() => reset()}>
                    Remove
                  </button>
                </div>
              )}

              {file && phase === 'uploading' && <p className="hint">Uploading to the local converter… {uploadPercent}%</p>}
              {inspecting && <p className="hint">{browserStage || 'Reading 7z header and OPF…'}</p>}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>2 · Conversion options</h2>
                <span className="pill">{isEpubz ? 'epubz → EPUB' : 'EPUB → epubz'}</span>
              </div>

              {!upload ? (
                <p className="hint">Select a file to configure its conversion.</p>
              ) : isEpubz ? (
                <>
                  <label className="field">
                    <span>Image output</span>
                    <div className="segmented">
                      {(['png', 'jpeg', 'keep'] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          className={image === value ? 'active' : ''}
                          onClick={() => setImage(value)}
                        >
                          {value === 'keep' ? 'Keep JXL' : value.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </label>
                  {image === 'jpeg' && (
                    <label className="field">
                      <span>
                        JPEG quality <b>{jpegQuality}</b>
                      </span>
                      <input
                        type="range"
                        min={1}
                        max={100}
                        value={jpegQuality}
                        onChange={(event) => setJpegQuality(Number(event.target.value))}
                      />
                    </label>
                  )}
                  {image === 'keep' && (
                    <p className="hint warn">
                      The EPUB will still contain JPEG XL images. MuPDF-based readers cannot show
                      them, so use PNG/JPEG unless you open it with an epubz-aware reader.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <label className="field checkbox">
                    <input type="checkbox" checked={jxl} onChange={(event) => setJxl(event.target.checked)} />
                    <span>
                      Convert PNG/JPEG illustrations to JPEG XL
                      {engine === 'server' && !jxlReady && <em> · cjxl not detected</em>}
                    </span>
                  </label>
                  {jxl && (
                    <>
                      <label className="field">
                        <span>JPEG XL mode</span>
                        <div className="segmented">
                          <button type="button" className={!jxlLossy ? 'active' : ''} onClick={() => setJxlLossy(false)}>
                            Lossless
                          </button>
                          <button type="button" className={jxlLossy ? 'active' : ''} onClick={() => setJxlLossy(true)}>
                            Lossy
                          </button>
                        </div>
                      </label>
                      {jxlLossy && (
                        <label className="field">
                          <span>
                            JPEG XL quality <b>{jxlQuality}</b>
                          </span>
                          <input
                            type="range"
                            min={1}
                            max={100}
                            value={jxlQuality}
                            onChange={(event) => setJxlQuality(Number(event.target.value))}
                          />
                        </label>
                      )}
                    </>
                  )}
                  <label className="field">
                    <span>
                      LZMA2 level <b>{level}</b>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={9}
                      value={level}
                      onChange={(event) => setLevel(Number(event.target.value))}
                    />
                  </label>
                  <label className="field checkbox">
                    <input type="checkbox" checked={verify} onChange={(event) => setVerify(event.target.checked)} />
                    <span>Verify the archive after packing</span>
                  </label>
                </>
              )}

              <div className="command">
                <code>{commandPreview}</code>
                <button type="button" className="ghost tiny" onClick={() => void copyCommand()}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              <button type="button" className="primary convert" disabled={!canConvert} onClick={() => void startConversion()}>
                {phase === 'converting' ? (
                  <>
                    <span className="spinner" /> Converting…
                  </>
                ) : isEpubz ? (
                  'Convert to EPUB'
                ) : (
                  'Pack as epubz'
                )}
              </button>

              {phase === 'converting' && (
                <p className="hint">
                  {engine === 'browser'
                    ? browserStage || 'Converting in your browser…'
                    : 'The Java converter is running locally. Large JPEG XL books can take a little while.'}
                </p>
              )}
            </section>
          </div>

          <aside className="column">
            <section className="panel">
              <div className="panel-head">
                <h2>Publication</h2>
                {info && <span className={`badge ${info.valid ? 'good' : 'bad'}`}>{info.valid ? 'valid' : 'invalid'}</span>}
              </div>

              {!isEpubz && <p className="hint">Metadata appears here after you choose an .epubz file.</p>}

              {isEpubz && !info && !inspecting && <p className="hint">Reading metadata…</p>}

              {info && (
                <>
                  <div className="title-block">
                    <strong>{info.title || 'Untitled publication'}</strong>
                    <span>{info.creators?.length ? info.creators.join(', ') : 'Unknown author'}</span>
                  </div>
                  <dl className="facts">
                    <div>
                      <dt>Files</dt>
                      <dd>{info.files ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>EPUB</dt>
                      <dd>{info.epubVersion || '—'}</dd>
                    </div>
                    <div>
                      <dt>Images</dt>
                      <dd>
                        {info.images ?? 0}
                        {info.jxlImages ? ` · ${info.jxlImages} JXL` : ''}
                      </dd>
                    </div>
                    <div>
                      <dt>Compressed</dt>
                      <dd>
                        {formatBytes(info.size)} ({formatRatio(info.ratio)})
                      </dd>
                    </div>
                    <div>
                      <dt>Uncompressed</dt>
                      <dd>{formatBytes(info.uncompressedSize)}</dd>
                    </div>
                    <div>
                      <dt>Language</dt>
                      <dd>{info.language || '—'}</dd>
                    </div>
                  </dl>
                  {info.cover && <p className="cover">Cover · {info.cover}</p>}
                  {info.drm && <p className="hint warn">This publication contains META-INF/encryption.xml; DRM is not supported.</p>}
                  {!!info.errors?.length && (
                    <ul className="issues bad">
                      {info.errors.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                  {!!info.warnings?.length && (
                    <ul className="issues">
                      {info.warnings.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>

            <section className={`panel result ${result ? 'has-result' : ''}`}>
              <div className="panel-head">
                <h2>Result</h2>
                {result && <span className="badge good">ready</span>}
              </div>

              {!result ? (
                <p className="hint">
                  {engine === 'browser'
                    ? 'Your converted book will be available here as an in-browser download.'
                    : 'Your converted book will be available here for download. Files are kept locally and expire after two hours.'}
                </p>
              ) : (
                <>
                  <div className="result-name">{result.filename}</div>
                  <div className="result-meta">
                    <span>{formatBytes(result.size)}</span>
                    {result.sha256 && <span title={result.sha256}>SHA-256 {result.sha256.slice(0, 16)}…</span>}
                  </div>
                  {!!result.warnings.length && (
                    <ul className="issues">
                      {result.warnings.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                  <a className="primary download" href={result.href} download={result.filename}>
                    Download {result.filename.endsWith('.epubz') ? 'epubz' : 'EPUB'}
                  </a>
                  <button
                    type="button"
                    className="ghost wide"
                    onClick={() => {
                      if (resultUrlRef.current) {
                        URL.revokeObjectURL(resultUrlRef.current)
                        resultUrlRef.current = null
                      }
                      setResult(null)
                      setPhase('ready')
                    }}
                  >
                    Convert again
                  </button>
                </>
              )}
            </section>
          </aside>
        </div>
      </main>

      <footer className="footer">
        <span>
          {engine === 'browser'
            ? 'epubz studio v1.0 · conversion runs in your browser (WASM)'
            : 'epubz studio v1.0 · runs the local `epubz` CLI'}
        </span>
        <span>
          {engine === 'browser'
            ? 'no files leave this device'
            : serverHealth?.command
              ? `command: ${serverHealth.command}`
              : 'converter not connected'}
        </span>
      </footer>
    </div>
  )
}
