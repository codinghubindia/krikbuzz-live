import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { ToastItem } from '../store/useAppStore';

/**
 * Resolution-independent atmospheric effects projected directly onto the anime stadium backdrop
 * on big moments (SIX, FOUR, WICKET). Zero fixed pixel alignment to background features,
 * zero interference with interactive UI (pointer-events-none, z-[2]).
 */
export function StadiumSkyFX({ event }: { event?: ToastItem }) {
  const reduced = useReducedMotion();
  if (!event) return null;

  const flip = event.id % 2 === 0;

  return (
    <div className="fixed inset-0 z-[2] pointer-events-none overflow-hidden" aria-hidden>
      <AnimatePresence mode="wait">
        {event.kind === 'six' && (
          <motion.div
            key={`fx-six-${event.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
            className="absolute inset-0"
          >
            {/* Subtle sky bloom */}
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 65% 42% at 50% 18%, rgba(56, 189, 248, 0.28) 0%, transparent 70%)',
              }}
            />
            {!reduced && (
              <svg viewBox="0 0 1000 500" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
                <defs>
                  <linearGradient id="sixTrail" x1={flip ? '1' : '0'} y1="0" x2={flip ? '0' : '1'} y2="0">
                    <stop offset="0%" stopColor="rgba(56, 189, 248, 0)" />
                    <stop offset="55%" stopColor="rgba(125, 211, 252, 0.78)" />
                    <stop offset="100%" stopColor="#ffffff" />
                  </linearGradient>
                  <filter id="skyGlow">
                    <feGaussianBlur stdDeviation="4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>
                {/* Soaring parabolic comet arc across the anime clouds */}
                <motion.path
                  d={flip ? 'M 540 430 Q 340 40 -40 165' : 'M 460 430 Q 660 40 1040 165'}
                  fill="none"
                  stroke="url(#sixTrail)"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                  filter="url(#skyGlow)"
                  initial={{ pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: [0, 1], opacity: [0, 1, 0.8, 0] }}
                  transition={{ duration: 1.35, ease: 'easeOut' }}
                />
                {/* Distant cloud burst flare */}
                <motion.circle
                  cx={flip ? 110 : 890}
                  cy={128}
                  r="8"
                  fill="none"
                  stroke="rgba(186, 230, 253, 0.9)"
                  strokeWidth="2.5"
                  initial={{ r: 6, opacity: 0 }}
                  animate={{ r: 68, opacity: [0, 0.85, 0] }}
                  transition={{ delay: 0.72, duration: 0.75, ease: 'easeOut' }}
                />
              </svg>
            )}
          </motion.div>
        )}

        {event.kind === 'four' && (
          <motion.div
            key={`fx-four-${event.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="absolute inset-0"
          >
            {/* Warm golden rim sweep */}
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse 70% 35% at 50% 82%, rgba(251, 191, 36, 0.32) 0%, transparent 72%)',
              }}
            />
            {!reduced && (
              <svg viewBox="0 0 1000 500" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
                <defs>
                  <linearGradient id="fourTrail" x1={flip ? '1' : '0'} y1="0" x2={flip ? '0' : '1'} y2="0">
                    <stop offset="0%" stopColor="rgba(245, 158, 11, 0)" />
                    <stop offset="60%" stopColor="rgba(251, 191, 36, 0.85)" />
                    <stop offset="100%" stopColor="#fff7d6" />
                  </linearGradient>
                </defs>
                {/* Fast low golden laser streak across the outfield */}
                <motion.path
                  d={flip ? 'M 520 415 Q 280 390 -30 355' : 'M 480 415 Q 720 390 1030 355'}
                  fill="none"
                  stroke="url(#fourTrail)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  initial={{ pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: [0, 1], opacity: [0, 1, 0] }}
                  transition={{ duration: 0.9, ease: 'easeOut' }}
                />
                <motion.circle
                  cx={flip ? 55 : 945}
                  cy={364}
                  r="6"
                  fill="none"
                  stroke="#fde68a"
                  strokeWidth="2.5"
                  initial={{ r: 5, opacity: 0 }}
                  animate={{ r: 54, opacity: [0, 0.85, 0] }}
                  transition={{ delay: 0.48, duration: 0.65, ease: 'easeOut' }}
                />
              </svg>
            )}
          </motion.div>
        )}

        {event.kind === 'wicket' && (
          <motion.div
            key={`fx-wicket-${event.id}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
            className="absolute inset-0"
          >
            {/* Crimson stadium floodlight flash around edges */}
            <motion.div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(ellipse at center, transparent 42%, rgba(220, 38, 38, 0.44) 100%)',
              }}
              animate={reduced ? { opacity: 0.8 } : { opacity: [0, 1, 0.35, 0.85, 0] }}
              transition={{ duration: 1.15 }}
            />
            {!reduced && (
              <svg viewBox="0 0 1000 500" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 w-full h-full">
                {/* Expanding crimson shockwave from central stadium pitch */}
                <motion.circle
                  cx="500"
                  cy="335"
                  r="14"
                  fill="none"
                  stroke="rgba(248, 113, 113, 0.85)"
                  strokeWidth="3"
                  initial={{ r: 12, opacity: 0.9 }}
                  animate={{ r: 300, opacity: 0 }}
                  transition={{ duration: 1.1, ease: 'easeOut' }}
                />
                <motion.circle
                  cx="500"
                  cy="335"
                  r="14"
                  fill="none"
                  stroke="rgba(255, 209, 102, 0.7)"
                  strokeWidth="2"
                  initial={{ r: 8, opacity: 0.8 }}
                  animate={{ r: 210, opacity: 0 }}
                  transition={{ delay: 0.14, duration: 0.95, ease: 'easeOut' }}
                />
              </svg>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
