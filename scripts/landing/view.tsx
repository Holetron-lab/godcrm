import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/shared/hooks/useTheme';
import LandingPage from '@/pages/landing/LandingPage';

export function LandingView() {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider><LandingPage /></ThemeProvider>
    </QueryClientProvider>
  );
}
