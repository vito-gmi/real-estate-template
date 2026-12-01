'use server';

import { z } from 'zod';
import { locationLevels } from '@/lib/domain/enums';
import { actionClient, actionErr, actionOk, type ActionResult } from '@/lib/safe-action';
import { currentStaffOrNull } from '@/server/auth/session';
import { revalidateTaxonomyCaches } from '@/server/cache';
import { clientIp, hashIp } from '@/server/rate-limit';
import { recordAudit } from '@/server/repositories/audit';
import * as taxonomy from '@/server/repositories/admin-taxonomy';
import {
  planTownImport,
  type ImportSummary,
  type TownDataset,
} from '@/features/locations/town-import';
import bulgariaTowns from '@/server/db/data/bulgaria-towns.json';

async function requireEditor() {
  return currentStaffOrNull('editor');
}

const coordinate = (min: number, max: number) => z.number().min(min).max(max).nullable().optional();

const locationFields = {
  nameBg: z.string().trim().min(2).max(80),
  nameEn: z.string().trim().min(2).max(80),
  slugBg: z.string().trim().max(80).optional(),
  slugEn: z.string().trim().max(80).optional(),
  // Optional and nullable: `undefined` leaves a stored pin alone on update,
  // `null` clears it. (Editing used to wipe coordinates the form never sent.)
  lat: coordinate(-90, 90),
  lng: coordinate(-180, 180),
  sortOrder: z.coerce.number<number>().int().optional(),
  isActive: z.boolean().optional(),
};

const createLocationSchema = z.object({
  parentId: z.uuid().nullable().optional(),
  level: z.enum(locationLevels),
  ...locationFields,
});

const updateLocationSchema = z.object({ id: z.uuid(), ...locationFields });

const featureSchema = z.object({
  key: z.string().trim().min(2).max(60),
  category: z.string().trim().min(2).max(40).default('general'),
  nameBg: z.string().trim().min(2).max(80),
  nameEn: z.string().trim().min(2).max(80),
  icon: z.string().trim().max(40).optional(),
  sortOrder: z.coerce.number<number>().int().default(0),
  isFilterable: z.boolean().default(true),
});

const WRITE_ERRORS: Record<taxonomy.LocationWriteError, { code: 'conflict' | 'validation' | 'not_found'; key: string }> = {
  duplicate: { code: 'conflict', key: 'admin.taxonomy.errors.duplicate' },
  slugTaken: { code: 'conflict', key: 'admin.taxonomy.errors.slugTaken' },
  parent: { code: 'validation', key: 'admin.taxonomy.errors.parent' },
  notFound: { code: 'not_found', key: 'errors.notFound' },
};

async function auditLocation(user: { id: string; email: string }, action: string, id: string) {
  await recordAudit({
    actorId: user.id,
    actorEmail: user.email,
    action,
    entityType: 'location',
    entityId: id,
    ipHash: hashIp(await clientIp()),
  });
}

export const createLocation = actionClient
  .metadata({ name: 'createLocation' })
  .inputSchema(createLocationSchema)
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await requireEditor();
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const result = await taxonomy.createLocation({ ...parsedInput, parentId: parsedInput.parentId ?? null });
    if (!result.ok) return actionErr(WRITE_ERRORS[result.error].code, WRITE_ERRORS[result.error].key);

    revalidateTaxonomyCaches();
    await auditLocation(user, 'taxonomy.location.create', result.id);
    return actionOk({ id: result.id });
  });

export const updateLocation = actionClient
  .metadata({ name: 'updateLocation' })
  .inputSchema(updateLocationSchema)
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await requireEditor();
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const { id, ...values } = parsedInput;
    const result = await taxonomy.updateLocation(id, values);
    if (!result.ok) return actionErr(WRITE_ERRORS[result.error].code, WRITE_ERRORS[result.error].key);

    revalidateTaxonomyCaches();
    await auditLocation(user, 'taxonomy.location.update', id);
    return actionOk({ id });
  });

/** Shows or hides a place on the public site (filters, forms, the editor). */
export const setLocationActive = actionClient
  .metadata({ name: 'setLocationActive' })
  .inputSchema(z.object({ id: z.uuid(), isActive: z.boolean() }))
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await requireEditor();
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    if (!(await taxonomy.setLocationActive(parsedInput.id, parsedInput.isActive))) {
      return actionErr('not_found', 'errors.notFound');
    }
    revalidateTaxonomyCaches();
    await auditLocation(
      user,
      parsedInput.isActive ? 'taxonomy.location.show' : 'taxonomy.location.hide',
      parsedInput.id,
    );
    return actionOk({ id: parsedInput.id });
  });

export const deleteLocation = actionClient
  .metadata({ name: 'deleteLocation' })
  .inputSchema(z.object({ id: z.uuid() }))
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await currentStaffOrNull('admin');
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const result = await taxonomy.deleteLocation(parsedInput.id);
    if (result === 'in_use') return actionErr('conflict', 'admin.taxonomy.errors.inUse');

    revalidateTaxonomyCaches();
    await auditLocation(user, 'taxonomy.location.delete', parsedInput.id);
    return actionOk({ id: parsedInput.id });
  });

/**
 * Adds every official Bulgarian town (hidden) and links the ones already
 * here. Safe to run again: places carrying an official code are skipped.
 */
export const importBulgarianTowns = actionClient
  .metadata({ name: 'importBulgarianTowns' })
  .inputSchema(z.object({}))
  .action(async (): Promise<ActionResult<ImportSummary>> => {
    const user = await currentStaffOrNull('admin');
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const plan = planTownImport(bulgariaTowns as TownDataset, await taxonomy.listLocationsForImport());
    const summary = await taxonomy.applyTownImport(plan);

    revalidateTaxonomyCaches();
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'taxonomy.location.import',
      entityType: 'location',
      entityId: null,
      diff: { towns: { from: null, to: summary } },
      ipHash: hashIp(await clientIp()),
    });
    return actionOk(summary);
  });

export const createFeature = actionClient
  .metadata({ name: 'createFeature' })
  .inputSchema(featureSchema)
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await requireEditor();
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const id = await taxonomy.createFeature(parsedInput);
    revalidateTaxonomyCaches();
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'taxonomy.feature.create',
      entityType: 'feature',
      entityId: id,
      ipHash: hashIp(await clientIp()),
    });
    return actionOk({ id });
  });

export const updateFeature = actionClient
  .metadata({ name: 'updateFeature' })
  .inputSchema(featureSchema.and(z.object({ id: z.uuid() })))
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await requireEditor();
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    const { id, ...values } = parsedInput;
    await taxonomy.updateFeature(id, values);
    revalidateTaxonomyCaches();
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'taxonomy.feature.update',
      entityType: 'feature',
      entityId: id,
      ipHash: hashIp(await clientIp()),
    });
    return actionOk({ id });
  });

export const deleteFeature = actionClient
  .metadata({ name: 'deleteFeature' })
  .inputSchema(z.object({ id: z.uuid() }))
  .action(async ({ parsedInput }): Promise<ActionResult<{ id: string }>> => {
    const user = await currentStaffOrNull('admin');
    if (!user) return actionErr('forbidden', 'errors.forbidden');

    await taxonomy.deleteFeature(parsedInput.id);
    revalidateTaxonomyCaches();
    await recordAudit({
      actorId: user.id,
      actorEmail: user.email,
      action: 'taxonomy.feature.delete',
      entityType: 'feature',
      entityId: parsedInput.id,
      ipHash: hashIp(await clientIp()),
    });
    return actionOk({ id: parsedInput.id });
  });
