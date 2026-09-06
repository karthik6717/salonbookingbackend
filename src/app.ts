import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { config } from './config';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import serviceRoutes from './routes/services';
import slotRoutes from './routes/slots';
import bookingRoutes from './routes/bookings';
import paymentRoutes, { webhookRouter } from './routes/payments';
import ratingRoutes from './routes/ratings';
import adminRoutes from './routes/admin';
import cartRoutes from './routes/cart';
import notificationRoutes from './routes/notifications';
import { errorHandler, notFoundHandler } from './middleware/validate';

export function buildApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin)) {
          return cb(null, true);
        }
        return cb(new Error('CORS blocked'));
      },
      credentials: true,
    })
  );
  app.use(morgan(config.env === 'production' ? 'combined' : 'dev'));

  // Webhook needs raw body BEFORE json parser
  app.use('/api/payments', webhookRouter);

  app.use(express.json({ limit: '256kb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/services', serviceRoutes);
  app.use('/api/slots', slotRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/ratings', ratingRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/cart', cartRoutes);
  app.use('/api/notifications', notificationRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
