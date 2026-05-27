// Note: the GA gpt-realtime-translate session is constrained — it does not
// accept top-level `instructions` like the general realtime model. Terminology
// steering will need a different mechanism (post-processing, glossary swap, or
// a future API field). The diabetes glossary lives in src/glossary.ts for now,
// ready to apply once the API supports it.

const TARGET_LANGUAGE = 'zh';

export interface TranslationEvent {
  type: 'partial' | 'final';
  /** 'zh' = translated Chinese output, 'en' = original English source */
  lang: 'zh' | 'en';
  text: string;
  itemId: string;
}

export type RealtimeStatus =
  | 'idle'
  | 'requesting-audio'
  | 'minting-token'
  | 'connecting'
  | 'connected'
  | 'stopped'
  | 'error';

export type AudioSource =
  | { kind: 'tab' }
  | { kind: 'mic'; deviceId?: string };

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  // Some browsers hide labels until permission has been granted at least once.
  // A throwaway getUserMedia call unlocks labels.
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach((t) => t.stop());
  } catch {
    // ignore — we'll still try to enumerate
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d) => ({
      deviceId: d.deviceId,
      label: d.label || `輸入裝置 ${d.deviceId.slice(0, 6)}`,
    }));
}

export class RealtimeTranslator {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private stream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;

  onEvent: ((e: TranslationEvent) => void) | null = null;
  onStatus: ((s: RealtimeStatus, detail?: string) => void) | null = null;
  onError: ((e: string) => void) | null = null;

  async start(source: AudioSource = { kind: 'tab' }): Promise<void> {
    if (source.kind === 'tab') {
      this.stream = await this.captureTabAudio();
    } else {
      this.stream = await this.captureMicAudio(source.deviceId);
    }

    const audioTracks = this.stream.getAudioTracks();
    if (audioTracks.length === 0) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      throw new Error('未取得音訊軌道。');
    }

    this.setStatus('minting-token', '向後端取得 ephemeral token…');
    const tokenRes = await fetch('/api/session', { method: 'POST' });
    if (!tokenRes.ok) {
      const txt = await tokenRes.text();
      throw new Error(`Token endpoint failed (${tokenRes.status}): ${txt}`);
    }
    const session = await tokenRes.json();
    // GA shape: { value: "ek_..." }. Some cookbook flows wrap as
    // { client_secret: "ek_..." } or legacy { client_secret: { value } }.
    const ephemeralKey: string | undefined =
      typeof session?.value === 'string'
        ? session.value
        : typeof session?.client_secret === 'string'
          ? session.client_secret
          : session?.client_secret?.value;
    if (!ephemeralKey) {
      throw new Error(
        `Session response missing ephemeral key. Got: ${JSON.stringify(session).slice(0, 200)}`,
      );
    }

    this.setStatus('connecting', '建立 WebRTC 連線…');
    this.pc = new RTCPeerConnection();

    // Remote audio playback (translated speech).
    this.audioEl = document.createElement('audio');
    this.audioEl.autoplay = true;
    this.pc.ontrack = (e) => {
      if (this.audioEl) this.audioEl.srcObject = e.streams[0];
    };

    // Push captured tab audio to the model.
    this.pc.addTrack(audioTracks[0], this.stream);

    // Data channel for control + transcript events.
    this.dc = this.pc.createDataChannel('oai-events');
    this.dc.addEventListener('open', () => {
      // Tighten VAD: shorter trailing silence -> model commits translation
      // earlier and Chinese lags less behind English. If the translate model
      // rejects turn_detection (codex flagged it as possibly unsupported),
      // an `error` event will surface in the UI and we can remove this.
      this.sendEvent({
        type: 'session.update',
        session: {
          audio: {
            input: { transcription: { model: 'gpt-realtime-whisper' } },
            output: { language: TARGET_LANGUAGE },
          },
          turn_detection: {
            type: 'server_vad',
            silence_duration_ms: 300,
            prefix_padding_ms: 200,
            threshold: 0.5,
          },
        },
      });
      this.setStatus('connected', '已連線，等待音訊…');
    });

    this.dc.addEventListener('message', (e) => {
      try {
        const msg = JSON.parse(e.data);
        this.handleEvent(msg);
      } catch {
        // ignore non-JSON
      }
    });

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    // GA SDP endpoint for translations — model is already bound by the
    // client_secret, so no ?model= query string here.
    const sdpRes = await fetch(
      'https://api.openai.com/v1/realtime/translations/calls',
      {
        method: 'POST',
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${ephemeralKey}`,
          'Content-Type': 'application/sdp',
        },
      },
    );

    if (!sdpRes.ok) {
      const txt = await sdpRes.text();
      throw new Error(`SDP exchange failed (${sdpRes.status}): ${txt}`);
    }

    await this.pc.setRemoteDescription({
      type: 'answer',
      sdp: await sdpRes.text(),
    });
  }

  private async captureTabAudio(): Promise<MediaStream> {
    this.setStatus('requesting-audio', '請在分享對話框選分頁並勾選「分享音訊」');
    const md = navigator.mediaDevices;
    if (!md?.getDisplayMedia) {
      throw new Error(
        '此瀏覽器不支援分頁音訊擷取。請改用 Chrome 或 Edge；Safari 不支援。' +
          '若必須用 Safari，請切換到「麥克風／輸入裝置」模式 + 虛擬音訊（如 BlackHole）。',
      );
    }
    let stream: MediaStream;
    try {
      stream = await md.getDisplayMedia({ audio: true, video: true });
    } catch (e: unknown) {
      const err = e as DOMException;
      if (err?.name === 'NotSupportedError' || /not supported/i.test(err?.message ?? '')) {
        throw new Error(
          '此瀏覽器不支援分頁音訊擷取（常見於 Safari）。請改用 Chrome / Edge，' +
            '或切換到「麥克風／輸入裝置」模式並搭配虛擬音訊裝置（macOS 上的 BlackHole / Loopback）。',
        );
      }
      if (err?.name === 'NotAllowedError') {
        throw new Error('使用者取消或未授權分頁分享。');
      }
      throw e;
    }
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('未取得分頁音訊。請在分享對話框務必勾選「分享音訊」。');
    }
    stream.getVideoTracks().forEach((t) => {
      t.stop();
      stream.removeTrack(t);
    });
    return stream;
  }

  private async captureMicAudio(deviceId?: string): Promise<MediaStream> {
    this.setStatus('requesting-audio', '請求麥克風／輸入裝置權限…');
    const constraints: MediaStreamConstraints = {
      audio: deviceId
        ? { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false }
        : { echoCancellation: false, noiseSuppression: false },
    };
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (e: unknown) {
      const err = e as DOMException;
      if (err?.name === 'NotAllowedError') {
        throw new Error('未授權麥克風存取。請到系統設定 / 瀏覽器設定開啟權限。');
      }
      if (err?.name === 'NotFoundError') {
        throw new Error('找不到指定的輸入裝置。');
      }
      throw e;
    }
  }

  private sendEvent(event: unknown) {
    if (this.dc?.readyState === 'open') {
      this.dc.send(JSON.stringify(event));
    }
  }

  private handleEvent(msg: any) {
    // GA translation API event families per OpenAI cookbook
    // (realtime_translation_guide). We listen ONLY for these to avoid
    // double-rendering if the backend ever emits compatibility aliases.
    switch (msg.type) {
      case 'session.output_transcript.delta': {
        this.onEvent?.({
          type: 'partial',
          lang: 'zh',
          text: msg.delta ?? '',
          itemId: msg.item_id ?? msg.response_id ?? 'pending',
        });
        break;
      }
      case 'session.output_transcript.done': {
        this.onEvent?.({
          type: 'final',
          lang: 'zh',
          text: msg.transcript ?? '',
          itemId: msg.item_id ?? msg.response_id ?? 'final',
        });
        break;
      }
      case 'session.input_transcript.delta': {
        this.onEvent?.({
          type: 'partial',
          lang: 'en',
          text: msg.delta ?? '',
          itemId: msg.item_id ?? 'pending',
        });
        break;
      }
      case 'session.input_transcript.done': {
        this.onEvent?.({
          type: 'final',
          lang: 'en',
          text: msg.transcript ?? '',
          itemId: msg.item_id ?? 'final',
        });
        break;
      }
      case 'error': {
        const detail = msg.error?.message ?? JSON.stringify(msg.error ?? msg);
        this.onError?.(detail);
        break;
      }
      default:
        if (import.meta.env.DEV) {
          // eslint-disable-next-line no-console
          console.debug('[realtime event]', msg.type, msg);
        }
        break;
    }
  }

  private setStatus(status: RealtimeStatus, detail?: string) {
    this.onStatus?.(status, detail);
  }

  stop() {
    this.dc?.close();
    this.pc?.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.audioEl) {
      this.audioEl.srcObject = null;
      this.audioEl.remove();
    }
    this.dc = null;
    this.pc = null;
    this.stream = null;
    this.audioEl = null;
    this.setStatus('stopped');
  }
}
