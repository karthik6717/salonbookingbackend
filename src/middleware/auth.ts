import { Request, Response, NextFunction } from 'express';
import { supabase, supabaseAnon } from '../db/supabase';
import { unauthorized, forbidden } from '../utils/errors';

export type AuthRole = 'customer' | 'admin';

export interface AuthUser {
  id: string;
  phone: string;
  role: AuthRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(unauthorized('Missing Bearer token'));
  }
  try {
    const token = header.slice(7);
    
    const {
      data: { user },
      error,
    } = await supabaseAnon.auth.getUser(token);
    if (error || !user) return next(unauthorized('Invalid or expired token'));

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, phone, role')
      .eq('id', user.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile) return next(unauthorized('Profile not found'));

    req.user = {
      id: profile.id,
      phone: profile.phone,
      role: profile.role,
    };
    return next();
  } catch (e) {
    return next(e);
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('Admin only'));
  return next();
}
