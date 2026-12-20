'use strict';

const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
// Tolerates quotes/whitespace pasted into Vercel's env UI: "value" / 'value' / value<newline>
const clean = (v) => String(v ?? '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
const strip = (v) => clean(v).replace(/\/+$/, '');

/**
 * Reads and validates configuration. Never throws and never echoes values:
 * `config.errors` only contains variable NAMES so it is safe to display.
 */
function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const mb = (v, d) => int(v, d) * 1024 * 1024;

  const config = {
    nodeEnv,
    isProduction,
    isTest: nodeEnv === 'test',
    port: int(env.PORT, 3000),
    supabase: {
      url: strip(env.SUPABASE_URL),
      publishableKey: clean(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY),
      secretKey: clean(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY),
      jwksUrl: strip(env.SUPABASE_JWKS_URL),
      jwtSecret: clean(env.SUPABASE_JWT_SECRET),
    },
    databaseUrl: clean(env.SUPABASE_DB_URL || env.DATABASE_URL),
    dbPoolMax: int(env.DB_POOL_MAX, 3),
    mongoUri: clean(env.MONGODB_URI),
    cloudinary: {
      cloudName: clean(env.CLOUDINARY_CLOUD_NAME),
      apiKey: clean(env.CLOUDINARY_API_KEY),
      apiSecret: clean(env.CLOUDINARY_API_SECRET),
    },
    clientOrigins: (env.CLIENT_ORIGIN || 'app://nodeshare')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    emailRedirectUrl: clean(env.EMAIL_REDIRECT_URL),
    rateLimit: {
      windowMs: int(env.RATE_LIMIT_WINDOW_MS, 60_000),
      max: int(env.RATE_LIMIT_MAX, 600),
      authMax: int(env.AUTH_RATE_LIMIT_MAX, 20),
      uploadMax: int(env.UPLOAD_RATE_LIMIT_MAX, 60),
    },
    limits: {
      editWindowMinutes: int(env.MESSAGE_EDIT_WINDOW_MINUTES, 60),
      unsendWindowMinutes: int(env.MESSAGE_UNSEND_WINDOW_MINUTES, 1440),
      maxGroupMembers: int(env.MAX_GROUP_MEMBERS, 100),
      maxMessageLength: 4000,
      maxBytes: {
        image: mb(env.MAX_IMAGE_MB, 10),
        video: mb(env.MAX_VIDEO_MB, 100),
        audio: mb(env.MAX_AUDIO_MB, 25),
        voice: mb(env.MAX_VOICE_MB, 10),
        document: mb(env.MAX_DOCUMENT_MB, 25),
        avatar: mb(env.MAX_AVATAR_MB, 5),
      },
    },
    presenceWindowSeconds: int(env.PRESENCE_WINDOW_SECONDS, 45),
    errors: [],
    warnings: [],
  };

  const need = (name, value) => {
    if (!value) config.errors.push(name);
  };
  need('SUPABASE_URL', config.supabase.url);
  need('SUPABASE_PUBLISHABLE_KEY', config.supabase.publishableKey);
  need('SUPABASE_DB_URL', config.databaseUrl);
  if (isProduction) {
    need('CLOUDINARY_CLOUD_NAME', config.cloudinary.cloudName);
    need('CLOUDINARY_API_KEY', config.cloudinary.apiKey);
    need('CLOUDINARY_API_SECRET', config.cloudinary.apiSecret);
  }
  if (config.databaseUrl && /\[YOUR-PASSWORD\]|YOUR-PASSWORD/i.test(config.databaseUrl)) {
    config.errors.push('SUPABASE_DB_URL (still contains the [YOUR-PASSWORD] placeholder)');
  }
  if (config.supabase.url && !/^https?:\/\//.test(config.supabase.url)) config.errors.push('SUPABASE_URL (must start with https://)');
  config.jwtVerification = Boolean(config.supabase.jwksUrl || config.supabase.jwtSecret);
  if (!config.mongoUri) config.warnings.push('MONGODB_URI is not set: audit events are written to the log only.');
  const cloudOk = config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret;
  config.mediaEnabled = Boolean(cloudOk);
  if (!cloudOk && !isProduction) config.warnings.push('Cloudinary is not configured: media endpoints return 503.');
  return config;
}

module.exports = { loadConfig };
