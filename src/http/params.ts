import { z } from 'zod';

/** The parameters of a route to an item by its name, such as `/api/users/:name`. */
export const nameParams = z.object({ name: z.string() });
