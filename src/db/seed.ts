import 'dotenv/config';
import { loadDataset } from './dataset.ts';
import { createRepository } from './index.ts';

async function main() {
  const dataset = loadDataset();
  const repo = await createRepository({ autoSeedIfEmpty: false });
  try {
    const counts = await repo.seedDataset(dataset.restaurants, dataset.dishes);
    console.log(
      JSON.stringify(
        {
          backend: repo.backend,
          restaurants: counts.restaurants,
          dishes: counts.dishes,
          expected: { restaurants: 120, dishes: 3000 },
          exact_match: counts.restaurants === 120 && counts.dishes === 3000,
        },
        null,
        2,
      ),
    );
    if (counts.restaurants !== 120 || counts.dishes !== 3000) {
      process.exitCode = 1;
    }
  } finally {
    await repo.close();
  }
}

main().catch((error) => {
  console.error('Seed failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
