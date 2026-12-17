import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './client';

/**
 * 获取当前后端版本。
 */
export function useNowVersion() {
    return useQuery({
        queryKey: ['update', 'now-version'],
        queryFn: () => apiRequest<string>('/api/v1/update/now-version'),
        refetchInterval: 300000,
        refetchOnMount: 'always',
    });
}
