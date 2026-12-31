import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { describeError } from './ui';

/** Refresh keeps the previous result visible until the replacement request succeeds. */
export function useData<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(current => current + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<T>(path, { signal: controller.signal }).then(setData).catch(error => {
      if (!controller.signal.aborted) setError(describeError(error));
    });
    return () => controller.abort();
  }, [path, revision]);
  return { data, error, refresh };
}
