import { z } from 'zod';

export const catalog = {
  body: ['male', 'female', 'robot'],
  outfit: ['coastal-hoodie', 'dock-jacket', 'field-overalls', 'rain-shell'],
  hat: ['none', 'dock-cap', 'knit-beanie', 'scout-visor'],
  accessory: ['none', 'canvas-satchel', 'sea-scarf', 'terminal-charm'],
  accent: ['lagoon', 'sunset', 'sand', 'lavender'],
} as const;

export const wardrobe = z.strictObject({
  body: z.enum(catalog.body), outfit: z.enum(catalog.outfit), hat: z.enum(catalog.hat),
  accessory: z.enum(catalog.accessory), accent: z.enum(catalog.accent),
});
export type Outfit = z.infer<typeof wardrobe>;

export const presenceLifetime = 15 * 60;
export const visitor = z.object({
  wallet: z.string().regex(/^0x[0-9a-f]{40}$/i),
  name: z.string(),
  source: z.enum(['ensv2-sepolia', 'local-fixture']),
  observedBlock: z.number().int().nonnegative(),
  appearance: wardrobe,
  eventId: z.uuid(),
  escrow: z.string().regex(/^0x[0-9a-f]{40}$/i).nullable(),
  seenAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
});
export type Visitor = z.infer<typeof visitor>;
