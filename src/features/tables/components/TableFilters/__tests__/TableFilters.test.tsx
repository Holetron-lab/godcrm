import { beforeEach, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { TableFilters } from '../TableFilters';

beforeEach(() => localStorage.setItem('god-crm-language', 'en'));

it('does not offer module creation from a universal table', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LanguageProvider>
        <MemoryRouter>
          <TableFilters
            columns={[]}
            searchQuery=""
            onSearchChange={() => undefined}
            searchColumns={[]}
            onSearchColumnsChange={() => undefined}
            selectFilters={{}}
            onSelectFiltersChange={() => undefined}
            dateFilters={{}}
            onDateFiltersChange={() => undefined}
            activeFilterColumns={[]}
            onActiveFilterColumnsChange={() => undefined}
            projectId={8408}
            tableIdProp={100966}
          />
        </MemoryRouter>
      </LanguageProvider>
    </QueryClientProvider>,
  );

  expect(screen.queryByTitle('New module')).not.toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/tables/100966?mode=raw');
});
