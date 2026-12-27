import { loadDataset } from './dataset.ts';
import { PostgresRepository } from './postgresRepository.ts';
import type { TwiggyRepository } from './repository.ts';

export interface CreateRepositoryOptions {
  databaseUrl?: string;
  autoSeedIfEmpty?: boolean;
}

export async function createRepository(
  options: CreateRepositoryOptions = {},
): Promise<TwiggyRepository> {
  const databaseUrl = (options.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set in Secrets to connect to PostgreSQL.');
  }

  const repo = new PostgresRepository(databaseUrl);
  await repo.init();

  if (options.autoSeedIfEmpty ?? true) {
    const dataset = loadDataset();
    const counts = await repo.getDatasetCounts();
    const isComplete =
      counts.restaurants >= dataset.restaurants.length &&
      counts.dishes >= dataset.dishes.length;

    if (!isComplete) {
      const seeded = await repo.seedDataset(dataset.restaurants, dataset.dishes);
      console.log(
        `[Twiggy DB] Seeded incomplete PostgreSQL dataset: ${seeded.restaurants} restaurants, ${seeded.dishes} dishes.`,
      );
    } else {
      console.log(
        `[Twiggy DB] Dataset already complete (${counts.restaurants} restaurants, ${counts.dishes} dishes); skipping seed.`,
      );
    }
  }

  return repo;
}
