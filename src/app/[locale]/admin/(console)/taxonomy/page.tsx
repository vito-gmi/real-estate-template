import { getTranslations } from 'next-intl/server';
import { LocationsTree } from '@/features/admin/components/locations-tree';
import { FeaturesManager } from '@/features/admin/components/taxonomy-manager';
import { planTownImport, summarise, type TownDataset } from '@/features/locations/town-import';
import type { Locale } from '@/i18n/routing';
import { hasRole, requireStaff } from '@/server/auth/session';
import bulgariaTowns from '@/server/db/data/bulgaria-towns.json';
import {
  listFeaturesAdmin,
  listLocationsAdmin,
  listLocationsForImport,
} from '@/server/repositories/admin-taxonomy';

export default async function AdminTaxonomyPage({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}) {
  const { locale } = await params;
  const user = await requireStaff(locale, { minimumRole: 'editor' });
  const isAdmin = hasRole(user, 'admin');

  const [t, locations, features, existing] = await Promise.all([
    getTranslations('admin'),
    listLocationsAdmin(),
    listFeaturesAdmin(),
    isAdmin ? listLocationsForImport() : Promise.resolve(null),
  ]);

  // How many official towns an import would still add (admins only).
  const dataset = bulgariaTowns as TownDataset & { source: { townsAsOf: string | null } };
  const importPending = existing ? summarise(planTownImport(dataset, existing)).townsToCreate : 0;

  return (
    <div className="space-y-10">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">{t('taxonomy.title')}</h1>
      <LocationsTree
        locations={locations}
        canDelete={isAdmin}
        canImport={isAdmin}
        importPending={importPending}
        importAsOf={dataset.source.townsAsOf}
      />
      <FeaturesManager features={features} canDelete={isAdmin} />
    </div>
  );
}
