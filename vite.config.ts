import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function realtimeTokenPlugin(apiKey: string | undefined): Plugin {
  return {
    name: 'realtime-token',
    configureServer(server) {
      server.middlewares.use('/api/session', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        if (!apiKey) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'OPENAI_API_KEY not set in .env' }));
          return;
        }
        try {
          const r = await fetch(
            'https://api.openai.com/v1/realtime/translations/client_secrets',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                session: {
                  model: 'gpt-realtime-translate',
                  audio: {
                    // Enable input transcription so we get the English source
                    // text via session.input_transcript.* events for bilingual
                    // subtitles. No noise_reduction: tab/line-in audio is
                    // already clean.
                    input: {
                      transcription: { model: 'gpt-realtime-whisper' },
                    },
                    // API only accepts ISO 639-1 codes; 'zh' is the only
                    // Chinese option. Use OpenCC client-side to coerce
                    // Simplified output to Traditional.
                    output: { language: 'zh' },
                  },
                },
              }),
            },
          );
          const text = await r.text();
          res.statusCode = r.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(text);
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: msg }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), realtimeTokenPlugin(env.OPENAI_API_KEY)],
    server: {
      port: 5173,
    },
  };
});
