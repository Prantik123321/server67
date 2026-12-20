
-- NodeShare schema v1. Primary source of truth: Supabase PostgreSQL.
-- Apply this file ONCE to a fresh Supabase project using SQL Editor, or run
-- npm run migrate from server/. Both paths record this migration below.

create table if not exists schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);

alter table schema_migrations enable row level security;

-- Profiles
create table profiles (
  id uuid primary key,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 50),
  bio text not null default '' check (char_length(bio) <= 280),
  avatar_url text,
  avatar_media_id uuid,
  last_seen_at timestamptz,
  show_last_seen text not null default 'everyone'
    check (show_last_seen in ('everyone','friends','nobody')),
  show_online boolean not null default true,
  notification_settings jsonb not null
    default '{"desktop":true,"sound":true,"preview":true,"groups":true}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index profiles_username_lower_key
  on profiles (lower(username) text_pattern_ops);

create index profiles_display_name_lower_idx
  on profiles (lower(display_name) text_pattern_ops);

-- Friendships
create table friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references profiles(id) on delete cascade,
  addressee_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_id <> addressee_id)
);

create unique index friendships_pair_key
  on friendships (
    least(requester_id, addressee_id),
    greatest(requester_id, addressee_id)
  );

create index friendships_addressee_idx
  on friendships (addressee_id, status);

create index friendships_requester_idx
  on friendships (requester_id, status);

-- Blocks
create table blocks (
  blocker_id uuid not null references profiles(id) on delete cascade,
  blocked_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create index blocks_blocked_idx on blocks (blocked_id);

-- Conversations
create table conversations (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('direct','group')),
  title text check (title is null or char_length(title) between 1 and 60),
  avatar_url text,
  created_by uuid references profiles(id) on delete set null,
  direct_key text unique,
  last_message_at timestamptz,
  last_message_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((type = 'direct') = (direct_key is not null))
);

create index conversations_updated_idx
  on conversations (updated_at);

-- Conversation members
create table conversation_members (
  conversation_id uuid not null references conversations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  role text not null default 'member'
    check (role in ('admin','member')),
  joined_at timestamptz not null default now(),
  history_from_seq bigint not null default 0,
  last_read_seq bigint not null default 0,
  last_delivered_seq bigint not null default 0,
  muted boolean not null default false,
  primary key (conversation_id, user_id)
);

create index conversation_members_user_idx
  on conversation_members (user_id);

-- Media
create table media (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references profiles(id) on delete cascade,
  purpose text not null
    check (purpose in ('message','avatar','group_avatar')),
  kind text not null
    check (kind in ('image','video','audio','voice','document')),
  conversation_id uuid references conversations(id) on delete set null,
  public_id text not null unique,
  resource_type text not null
    check (resource_type in ('image','video','raw')),
  delivery_type text not null
    check (delivery_type in ('authenticated','upload')),
  mime text not null,
  original_name text not null,
  declared_bytes bigint not null check (declared_bytes > 0),
  bytes bigint,
  format text,
  version bigint,
  width integer,
  height integer,
  duration numeric,
  status text not null default 'pending'
    check (status in ('pending','ready')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index media_owner_idx
  on media (owner_id, created_at desc);

-- Messages
create table messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  conversation_id uuid not null references conversations(id) on delete cascade,
  sender_id uuid references profiles(id) on delete set null,
  type text not null
    check (type in ('text','image','video','audio','voice','document','system')),
  body text not null default '' check (char_length(body) <= 4000),
  reply_to_id uuid references messages(id) on delete set null,
  forwarded boolean not null default false,
  media_id uuid references media(id) on delete set null,
  client_id text check (client_id is null or char_length(client_id) <= 64),
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index messages_conversation_seq_idx
  on messages (conversation_id, seq desc);

create index messages_updated_idx
  on messages (updated_at);

create index messages_media_idx
  on messages (media_id)
  where media_id is not null;

create unique index messages_client_dedupe_key
  on messages (sender_id, client_id)
  where client_id is not null;

-- Message reactions
create table message_reactions (
  message_id uuid not null references messages(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

-- Delete for me
create table message_hidden (
  message_id uuid not null references messages(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  primary key (message_id, user_id)
);

-- Typing events
create table typing_events (
  conversation_id uuid not null references conversations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  expires_at timestamptz not null,
  primary key (conversation_id, user_id)
);

-- Row Level Security
alter table profiles enable row level security;
alter table friendships enable row level security;
alter table blocks enable row level security;
alter table conversations enable row level security;
alter table conversation_members enable row level security;
alter table media enable row level security;
alter table messages enable row level security;
alter table message_reactions enable row level security;
alter table message_hidden enable row level security;
alter table typing_events enable row level security;

-- Deny direct access to Supabase client roles
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema public from anon;
  end if;

  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on all tables in schema public from authenticated;
  end if;

  if to_regclass('auth.users') is not null then
    alter table profiles
      add constraint profiles_auth_user_fk
      foreign key (id) references auth.users(id) on delete cascade;
  end if;
end $$;

-- Record migration
insert into schema_migrations (name)
values ('001_init.sql')
on conflict (name) do nothing;
