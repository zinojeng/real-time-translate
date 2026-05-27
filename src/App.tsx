import { useEffect, useMemo, useRef, useState } from 'react';
import * as OpenCC from 'opencc-js';
import {
  RealtimeTranslator,
  listAudioInputDevices,
  type AudioInputDevice,
  type AudioSource,
  type RealtimeStatus,
  type TranslationEvent,
} from './realtime';

interface Segment {
  id: string;
  text: string;
  done: boolean;
}

type SourceKind = 'tab' | 'mic';

function splitSentences(text: string): string[] {
  // Split after Chinese OR English sentence-ending punctuation, keeping the
  // punctuation with its sentence. Whitespace after the split is dropped.
  return text
    .split(/(?<=[.?!。？！])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const STATUS_LABEL: Record<RealtimeStatus, string> = {
  idle: '未啟動',
  'requesting-audio': '請求音訊權限',
  'minting-token': '取得 token',
  connecting: '連線中',
  connected: '已連線',
  stopped: '已停止',
  error: '錯誤',
};

export default function App() {
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState<RealtimeStatus>('idle');
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [zhSegs, setZhSegs] = useState<Segment[]>([]);
  const [enSegs, setEnSegs] = useState<Segment[]>([]);
  const [sourceKind, setSourceKind] = useState<SourceKind>('tab');
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [micDeviceId, setMicDeviceId] = useState<string>('');

  const translatorRef = useRef<RealtimeTranslator | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // cn → tw with phrase substitution (软件 → 軟體, etc.). Build once.
  const toTraditional = useMemo(
    () => OpenCC.Converter({ from: 'cn', to: 'twp' }),
    [],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [zhSegs, enSegs]);

  const refreshDevices = async () => {
    try {
      const list = await listAudioInputDevices();
      setDevices(list);
      if (list.length && !list.find((d) => d.deviceId === micDeviceId)) {
        setMicDeviceId(list[0].deviceId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (sourceKind === 'mic' && devices.length === 0) {
      void refreshDevices();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKind]);

  const handleEvent = (e: TranslationEvent) => {
    // Translation API gives different item_ids to source (en) vs translated
    // (zh) streams for the same audio turn, so we keep two ordered buffers
    // and pair them positionally at render time.
    const text = e.lang === 'zh' ? toTraditional(e.text) : e.text;
    const setter = e.lang === 'zh' ? setZhSegs : setEnSegs;

    setter((prev) => {
      const idx = prev.findIndex((s) => s.id === e.itemId);
      const base: Segment =
        idx >= 0 ? prev[idx] : { id: e.itemId, text: '', done: false };
      const next: Segment = {
        ...base,
        text: e.type === 'final' ? text || base.text : base.text + text,
        done: e.type === 'final' ? true : base.done,
      };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = next;
        return copy;
      }
      return [...prev, next];
    });
  };

  const start = async () => {
    if (starting || running) return;
    setStarting(true);
    setError(null);
    const t = new RealtimeTranslator();
    t.onStatus = (s, detail) => {
      setStatus(s);
      setStatusDetail(detail ?? '');
    };
    t.onEvent = handleEvent;
    t.onError = (msg) => setError(msg);
    translatorRef.current = t;
    try {
      const source: AudioSource =
        sourceKind === 'mic'
          ? { kind: 'mic', deviceId: micDeviceId || undefined }
          : { kind: 'tab' };
      await t.start(source);
      setRunning(true);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setStatus('error');
      t.stop();
      translatorRef.current = null;
    } finally {
      setStarting(false);
    }
  };

  const stop = () => {
    translatorRef.current?.stop();
    translatorRef.current = null;
    setRunning(false);
  };

  const clear = () => {
    setZhSegs([]);
    setEnSegs([]);
  };

  // The translation API often groups a long stretch of continuous speech into
  // a single item, so item-level pairing collapses into one giant row. We
  // instead concatenate all delta text per language and split into sentences
  // at render time, then pair sentences by index for the "zh-then-en" layout.
  const zhSentences = useMemo(
    () => splitSentences(zhSegs.map((s) => s.text).join(' ')),
    [zhSegs],
  );
  const enSentences = useMemo(
    () => splitSentences(enSegs.map((s) => s.text).join(' ')),
    [enSegs],
  );
  const rowCount = Math.max(zhSentences.length, enSentences.length);
  const hasLines = rowCount > 0;

  const downloadTranscript = () => {
    const body = Array.from({ length: rowCount })
      .map((_, i) => {
        const zh = (zhSentences[i] ?? '').trim();
        const en = (enSentences[i] ?? '').trim();
        if (zh && en) return `${zh}\n${en}`;
        return zh || en;
      })
      .filter(Boolean)
      .join('\n\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `transcript-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="app">
      <header>
        <div className="title">
          <h1>MedTrans</h1>
          <span className="subtitle">糖尿病學會議 · 即時英→中翻譯</span>
        </div>
        <div className="controls">
          <div className="source-picker" role="group" aria-label="音訊來源">
            <button
              className={'pill ' + (sourceKind === 'tab' ? 'active' : '')}
              disabled={running}
              onClick={() => setSourceKind('tab')}
              title="從另一個分頁/視窗擷取音訊（Chrome / Edge 才支援）"
            >
              分頁音訊
            </button>
            <button
              className={'pill ' + (sourceKind === 'mic' ? 'active' : '')}
              disabled={running}
              onClick={() => setSourceKind('mic')}
              title="從麥克風或虛擬音訊裝置擷取（任何瀏覽器，含 Safari）"
            >
              麥克風／輸入裝置
            </button>
          </div>
          {sourceKind === 'mic' && (
            <select
              className="device-select"
              disabled={running}
              value={micDeviceId}
              onChange={(e) => setMicDeviceId(e.target.value)}
              onFocus={refreshDevices}
            >
              {devices.length === 0 && <option value="">（點此載入裝置）</option>}
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          )}
          {running ? (
            <button onClick={stop} className="stop">⏹ 停止</button>
          ) : (
            <button onClick={start} disabled={starting} className="start">
              {starting ? '啟動中…' : '▶ 開始翻譯'}
            </button>
          )}
          <button onClick={clear} disabled={running || !hasLines}>
            清空
          </button>
          <button onClick={downloadTranscript} disabled={!hasLines}>
            下載逐字稿
          </button>
          <span className={`status status-${status}`}>
            <span className="dot" /> {STATUS_LABEL[status]}
            {statusDetail && <span className="detail"> · {statusDetail}</span>}
          </span>
        </div>
      </header>

      {error && (
        <div className="error">
          ⚠ {error}
          <button className="dismiss" onClick={() => setError(null)}>×</button>
        </div>
      )}

      <main ref={scrollRef} className="subtitles">
        {!hasLines && !running && (
          <div className="hint">
            <h2>使用方式</h2>
            <p><strong>方法 A · 分頁音訊（推薦，Chrome / Edge）</strong></p>
            <ol>
              <li>用 Chrome / Edge 開這個頁面（Safari 不支援分頁音訊）</li>
              <li>另一個分頁開會議（Zoom Web、Teams、YouTube Live、Vimeo…）</li>
              <li>選「分頁音訊」→ 按 <strong>▶ 開始翻譯</strong></li>
              <li>在分享對話框選那個分頁，<strong>務必勾選「分享音訊 / Share audio」</strong></li>
            </ol>
            <p><strong>方法 B · 麥克風／虛擬音訊（任何瀏覽器，含 Safari）</strong></p>
            <ol>
              <li>macOS 上安裝 <a href="https://existential.audio/blackhole/" target="_blank" rel="noreferrer">BlackHole</a>（免費）或 Loopback</li>
              <li>到「Audio MIDI 設定」建立 Multi-Output Device（喇叭 + BlackHole），系統輸出設成它，你才聽得到、程式也才抓得到</li>
              <li>本頁切「麥克風／輸入裝置」→ 下拉選 BlackHole → <strong>▶ 開始翻譯</strong></li>
            </ol>
            <p className="note">
              提示：模型已預載糖尿病/內分泌術語表（SGLT2、GLP-1、EMPEROR、SURPASS、HbA1c…），藥名與 trial 名稱會保留英文原文。
            </p>
          </div>
        )}
        {Array.from({ length: rowCount }).map((_, i) => {
          const zh = zhSentences[i] ?? '';
          const en = enSentences[i] ?? '';
          // Treat the last row as "in progress" — its text may still be
          // streaming and lack closing punctuation.
          const isLast = i === rowCount - 1;
          return (
            <div key={i} className="line">
              <div className={'zh ' + (isLast && !zh.match(/[.?!。？！]$/) ? 'partial' : 'final')}>
                {zh || <span className="placeholder">…</span>}
              </div>
              <div className={'en ' + (isLast && !en.match(/[.?!。？！]$/) ? 'partial' : 'final')}>
                {en || <span className="placeholder">…</span>}
              </div>
            </div>
          );
        })}
      </main>
    </div>
  );
}
