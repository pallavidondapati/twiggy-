import fs from 'node:fs';
import path from 'node:path';
import type { DishRecord, RestaurantRecord } from '../types.ts';

export const DEFAULT_RESTAURANTS_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/restaurants_4b5456c2.json',
);

export const DEFAULT_DISHES_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/dishes_c83e1dea.json',
);

export interface LoadedDataset {
  restaurants: RestaurantRecord[];
  dishes: DishRecord[];
}

export function loadDataset(
  restaurantsPath: string = DEFAULT_RESTAURANTS_PATH,
  dishesPath: string = DEFAULT_DISHES_PATH,
): LoadedDataset {
  const restaurantsRaw = fs.readFileSync(restaurantsPath, 'utf8');
  const dishesRaw = fs.readFileSync(dishesPath, 'utf8');

  const restaurants = JSON.parse(restaurantsRaw) as RestaurantRecord[];
  const dishes = JSON.parse(dishesRaw) as DishRecord[];

  if (!Array.isArray(restaurants) || !Array.isArray(dishes)) {
    throw new Error('Dataset files must contain JSON arrays.');
  }

  return { restaurants, dishes };
}
