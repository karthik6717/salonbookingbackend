import { createClient, SupabaseClient } from '@supabase/supabase-js';
import WebSocket from 'ws';
import { config } from '../config';

// Supabase Realtime requires a WebSocket constructor. Node <22 has no native WebSocket;
// the `ws` package fills that gap. We don't actually use realtime in this backend, but
// the client always instantiates RealtimeClient so the transport must be provided.
const clientOptions = {
  auth: { autoRefreshToken: false, persistSession: false },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  realtime: { transport: WebSocket as any },
};

export const supabaseAdmin: SupabaseClient = createClient(
  config.supabase.url,
  config.supabase.serviceRoleKey,
  clientOptions
);

export const supabaseAnon: SupabaseClient = createClient(
  config.supabase.url,
  config.supabase.anonKey,
  clientOptions
);

export const supabase = supabaseAdmin;
