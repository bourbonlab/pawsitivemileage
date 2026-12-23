import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';

/**
 * A mutation that creates something. Each attempt carries an Idempotency-Key; sending the same
 * thing again after a failure reuses the key, so if the first attempt did reach the API, the
 * retry returns what it made instead of making a second one.
 */
export function useCreate<Body, Result>({ create, onSuccess }: {
  create: (body: Body, idempotencyKey: string) => Promise<Result>;
  onSuccess: () => void;
}) {
  const failed = useRef<{ content: string; key: string } | null>(null);
  return useMutation({
    mutationFn: async (body: Body) => {
      const content = JSON.stringify(body);
      const key = failed.current?.content === content ? failed.current.key : crypto.randomUUID();
      failed.current = { content, key };
      const result = await create(body, key);
      failed.current = null;
      return result;
    },
    onSuccess,
  });
}
