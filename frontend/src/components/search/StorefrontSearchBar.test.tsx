import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import StorefrontSearchBar from './StorefrontSearchBar';

const mocks = vi.hoisted(() => ({
  d1Products: [
    {
      id: 'prod-nat',
      title: 'Figura Nacional Goku Super Saiyajin Edición Especial',
      slug: 'figura-nacional-goku',
      base_price: 2110,
      currency: 'UYU',
      product_images: [{ id: 'img-1', url: 'https://example.com/goku.jpg', is_primary: true }],
    },
    {
      id: 'prod-vendor',
      title: 'Figura Vendor Vegeta Scouter Coleccionable Premium',
      slug: 'figura-vendor-vegeta',
      base_price: 1580,
      currency: 'UYU',
      product_images: [{ id: 'img-2', url: 'https://example.com/vegeta.jpg', is_primary: true }],
    },
    {
      id: 'prod-intl',
      title: 'Hot Toys Batman Deluxe International Edition',
      slug: 'hot-toys-batman-intl',
      base_price: 349.99,
      currency: 'USD',
      product_images: [{ id: 'img-3', url: 'https://example.com/batman.jpg', is_primary: true }],
    },
  ],
}));

vi.mock('../../lib/providers/PublicCatalogProvider', () => ({
  PublicCatalogProvider: {
    isDomainEnabled: (domain: string) => domain === 'search',
    searchCatalog: async () => ({
      data: {
        products: mocks.d1Products,
      },
    }),
    getProducts: async () => ({ data: { products: [] } }),
  },
}));

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            or: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        }),
      }),
    }),
  },
}));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

it('renders product suggestions with image and 2-line title only, without prices or currency symbols, while preserving brands and licenses', async () => {
  render(
    <MemoryRouter>
      <StorefrontSearchBar
        aiSearchEnabled
        allBrands={[{ id: 'b1', name: 'Bandai', slug: 'bandai' }]}
        activeLicenses={[{ id: 'l1', name: 'Dragon Ball', slug: 'dragon-ball' }]}
      />
    </MemoryRouter>
  );

  const input = screen.getByPlaceholderText(/Buscar figuras, marcas/i);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: 'ba' } });

  await waitFor(() => {
    expect(screen.getByText('Productos sugeridos')).toBeInTheDocument();
  });

  // All 3 product types render their titles and thumbnails with links
  for (const prod of mocks.d1Products) {
    const titleEl = screen.getByText(prod.title);
    expect(titleEl).toBeInTheDocument();
    expect(titleEl.className).toContain('line-clamp-2');

    const imgEl = screen.getByAltText(prod.title);
    expect(imgEl).toBeInTheDocument();

    const linkEl = titleEl.closest('a');
    expect(linkEl).toHaveAttribute('href', `/producto/${prod.slug}`);
  }

  // Brands and licenses suggestions remain intact
  expect(screen.getByRole('link', { name: 'Bandai' })).toHaveAttribute('href', '/marca/bandai');

  // No prices or currency symbols anywhere in the dropdown
  const containerText = document.body.textContent || '';
  expect(containerText).not.toMatch(/UYU|USD|US\$|\$\s*\d|84\.575|63\.325|2\.110|1\.580|349/);
});
