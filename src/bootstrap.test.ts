import { expect, test } from 'vitest';
import { z } from 'zod';

test('schema validation dependency executes', () => {
  const schema = z.object({ email: z.email() });
  expect(schema.safeParse({ email: 'demo@example.com' }).success).toBe(true);
  expect(schema.safeParse({ email: 'invalid' }).success).toBe(false);
});
