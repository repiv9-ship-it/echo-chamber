import { config as loadEnv } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) loadEnv({ path: rootEnv, quiet: true });

const str = (k: string, d = '') => (process.env[k] ?? d).trim();
const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

function readOptional(path: string): string | null {
  if (!path) return null;
  try { return readFileSync(path, 'utf8'); } catch { throw new Error(`Cannot read file ${path} (from .env)`); }
}

export const config = {
  supabaseUrl: str('SUPABASE_URL'),
  supabasePublishableKey: str('SUPABASE_PUBLISHABLE_KEY') || str('SUPABASE_ANON_KEY'),
  supabaseServiceKey: str('SUPABASE_SERVICE_ROLE_KEY') || str('SUPABASE_SECRET_KEY'),
  /** No permanent server (Vercel): devices are listened to only while somebody has the app open. */
  onDemand: Boolean(process.env.VERCEL),
  apiPort: num('API_PORT', 8787),
  apiHost: str('API_HOST', '127.0.0.1'),
  webOrigin: str('WEB_ORIGIN', 'http://localhost:5173'),
  /** Web Push (critical alerts on phones). Keys: `npx web-push generate-vapid-keys`. Empty = push disabled. */
  push: { publicKey: str('VAPID_PUBLIC_KEY'), privateKey: str('VAPID_PRIVATE_KEY'), subject: str('VAPID_SUBJECT', 'mailto:alerts@example.com') },
  mqtt: {
    /** embedded: built-in broker with per-device logins. hivemq: an external (e.g. public HiveMQ) broker with signed messages. */
    mode: (str('MQTT_MODE', 'embedded') === 'hivemq' ? 'hivemq' : 'embedded') as 'embedded' | 'hivemq',
    external: {
      host: str('MQTT_EXTERNAL_HOST', 'broker.hivemq.com'),
      port: num('MQTT_EXTERNAL_PORT', 8883),
      tls: str('MQTT_EXTERNAL_TLS', 'true') !== 'false',
      username: str('MQTT_EXTERNAL_USERNAME'),
      password: str('MQTT_EXTERNAL_PASSWORD')
    },
    /** Master key for per-device message signing (hivemq mode). 32+ random bytes, hex. Never leaves the server. */
    signingKey: str('DEVICE_SIGNING_KEY'),
    /**
     * hivemq mode: also accept UNSIGNED messages from known device topics, so the unmodified reference sketch works.
     * Then anyone who sees a topic on the public broker can fake that device's data. Tests and demos only.
     */
    acceptUnsigned: str('MQTT_ACCEPT_UNSIGNED', 'false') === 'true',
    port: num('MQTT_PORT', 1883),
    /** Plain TCP is for development only. Set MQTT_ALLOW_PLAINTEXT=false in production. */
    allowPlaintext: str('MQTT_ALLOW_PLAINTEXT', 'true') !== 'false',
    tlsPort: num('MQTT_TLS_PORT', 8883),
    tlsCert: readOptional(str('MQTT_TLS_CERT_FILE')),
    tlsKey: readOptional(str('MQTT_TLS_KEY_FILE')),
    caCert: readOptional(str('MQTT_TLS_CA_FILE')),
    /** Hostname devices use to reach this broker (written into echo_config.h). */
    publicHost: str('MQTT_PUBLIC_HOST', 'localhost'),
    maxMsgsPerMinute: num('MQTT_MAX_MSGS_PER_MIN', 600)
  },
  groq: {
    apiKey: str('GROQ_API_KEY'),
    model: str('GROQ_MODEL', 'openai/gpt-oss-120b'),
    /** Tried in order when the main model's quota or rate limit is reached (Groq limits each model separately). */
    fallbackModels: str('GROQ_FALLBACK_MODELS', 'openai/gpt-oss-20b,qwen/qwen3.8-27b').split(','),
    /** Read room photos, in this order; must accept images (Groq has only one such model today). */
    visionModels: str('GROQ_VISION_MODEL', 'qwen/qwen3.8-27b').split(','),
    baseUrl: str('GROQ_BASE_URL', 'https://api.groq.com/openai/v1')
  },
  /** Optional second provider for room photos, used when Groq's photo model is at its limit. OpenAI-compatible. */
  gemini: {
    apiKey: str('GEMINI_API_KEY'),
    visionModels: str('GEMINI_VISION_MODELS', 'gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite').split(','),
    baseUrl: str('GEMINI_BASE_URL', 'https://generativelanguage.googleapis.com/v1beta/openai')
  },
  /** Compiling device programs for the setup assistant. Empty path = look in the usual places. */
  arduino: {
    cli: str('ARDUINO_CLI'),
    /** Extra libraries and finished programs are kept here. */
    dir: fileURLToPath(new URL('../../../.arduino', import.meta.url))
  },
  telemetryRetentionDays: num('TELEMETRY_RETENTION_DAYS', 90),
  webDist: fileURLToPath(new URL('../../web/dist', import.meta.url))
};

export function assertConfig() {
  const missing: string[] = [];
  if (!config.supabaseUrl) missing.push('SUPABASE_URL');
  if (!config.supabasePublishableKey) missing.push('SUPABASE_PUBLISHABLE_KEY');
  if (!config.supabaseServiceKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. See .env.example.`);
  }
  if (config.mqtt.mode === 'hivemq' && config.mqtt.signingKey.length < 32) {
    throw new Error('MQTT_MODE=hivemq needs DEVICE_SIGNING_KEY (at least 32 hex characters) in .env. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  }
  if (config.supabaseServiceKey === config.supabasePublishableKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY must be the secret/service key, not the publishable key.');
  }
}

export const mqttTls = () => Boolean(config.mqtt.tlsCert && config.mqtt.tlsKey);
