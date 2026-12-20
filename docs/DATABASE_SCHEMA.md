# Database Schema

Primary source of truth: **Supabase PostgreSQL**. Migration: `server/migrations/001_init.sql` (applied by `npm run migrate`, tracked in `schema_migrations`).
MongoDB Atlas holds one auxiliary collection only (`audit_events`, below).

## Tables (PostgreSQL)

| Table | Purpose | Key columns / constraints |
|---|---|---|
| `profiles` | One row per Supabase Auth user | PK `id` (= `auth.users.id`, FK `on delete cascade` added automatically when the `auth` schema exists); `username` unique case-insensitively (`lower(username)` unique index) and `^[A-Za-z0-9_]{3,24}$`; `display_name` 1-50; `bio` ≤ 280; `avatar_url`; `last_seen_at`; `show_last_seen` (`everyone|friends|nobody`); `show_online`; `notification_settings` jsonb |
| `friendships` | Friend requests and friendships | PK `id`; `requester_id`, `addressee_id` → `profiles` (cascade); `status` (`pending|accepted`); **unique** on `(least(requester,addressee), greatest(...))` so a pair can only have one row; `check requester <> addressee` |
| `blocks` | Blocks | PK `(blocker_id, blocked_id)`; index on `blocked_id` |
| `conversations` | Direct chats and groups | PK `id`; `type` (`direct|group`); `title` (≤ 60); `avatar_url`; `direct_key` **unique** (`"<lowUuid>:<highUuid>"`, guarantees one DM per pair; constraint `(type='direct') = (direct_key is not null)`); `last_message_at`, `last_message_seq`, `updated_at` (sync cursor) |
| `conversation_members` | Membership + per-member state | PK `(conversation_id, user_id)`; `role` (`admin|member`); `history_from_seq` (members never see messages from before they joined); `last_read_seq`, `last_delivered_seq` (real receipts); `muted`; index on `user_id` |
| `messages` | Messages | PK `id`; `seq` bigint identity **unique** (global ordering / cursor); `conversation_id` (cascade); `sender_id` (set null); `type` (`text|image|video|audio|voice|document|system`); `body` ≤ 4000; `reply_to_id` (set null); `forwarded`; `media_id`; `client_id` (**unique per sender** → idempotent sends); `edited_at`, `deleted_at`, `updated_at` (sync). Indexes: `(conversation_id, seq desc)`, `(updated_at)`, `(media_id)` |
| `message_reactions` | Reactions | PK `(message_id, user_id, emoji)` |
| `message_hidden` | "Delete for me" | PK `(message_id, user_id)` |
| `media` | Upload metadata | PK `id`; `owner_id`; `purpose` (`message|avatar|group_avatar`); `kind`; `public_id` **unique**; `resource_type` (`image|video|raw`); `delivery_type` (`authenticated|upload`); `declared_bytes` (client claim) vs `bytes` (verified with Cloudinary); `status` (`pending|ready`) |
| `typing_events` | Ephemeral typing state | PK `(conversation_id, user_id)`, `expires_at` (6 s) |
| `schema_migrations` | Applied migrations | PK `name` |

## Relationships
`profiles 1—* friendships/blocks/conversation_members/messages/media` · `conversations 1—* conversation_members/messages` · `messages 1—* message_reactions/message_hidden` · `media 1—* messages` (a media row can be referenced by several messages after forwarding).

## Row Level Security and permissions
- RLS is **enabled on every table with no policies**: Supabase client roles (`anon`, `authenticated`) can never read or write them through the Data API (PostgREST). The migration also revokes their table privileges.
- All access happens in the API server over a direct Postgres connection (`SUPABASE_DB_URL`, role `postgres`, which bypasses RLS). Authorization is therefore enforced in server code (membership checks in `services/shared.js#requireMember`, ownership checks per service) and verified by the integration tests (outsiders get `404` for conversations, messages, media).
- Consequence: Supabase Realtime `postgres_changes` is intentionally not used (it would require RLS read policies). Realtime is implemented by cursor-based sync (see README).

## Access rules enforced by queries
- A user can only read messages with `seq > history_from_seq` of conversations they are a member of.
- Media is readable by its owner, by anyone for public avatars, or by members of a conversation containing a **non-deleted** message that references it.
- Blocking deletes the friendship; blocked users receive `404` for the blocker's profile and cannot send requests or direct messages.

## MongoDB (Atlas) — `audit_events`
Append-only security log (`auth.register`, `auth.login`, `auth.login_failed`, `auth.logout`, `auth.password_reset_requested`, `auth.password_updated`). Fields: `event`, `at`, `userId?`, `ip?`, `code?`. TTL index expires documents after 90 days. Justification: schemaless, write-heavy, never joined, auto-expiring; nothing is duplicated from PostgreSQL. Optional: without `MONGODB_URI` events go to the server log.

## Setup
```bash
cd server
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres" npm run migrate
```
Use the *direct* connection (or session pooler) for migrations and the *transaction pooler* (port 6543) for the running Vercel deployment.
