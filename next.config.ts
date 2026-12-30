import type { NextConfig } from 'next';
import * as dotenv from 'dotenv';
import * as path from 'path';

try {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.local'), override: false });
} catch {}

const nextConfig: NextConfig = {
  devIndicators: false,
  allowedDevOrigins: process.env.RECRUITING_E2E === '1' ? ['127.0.0.1'] : undefined,
  distDir: process.env.RECRUITING_E2E === '1' ? '.next-e2e' : '.next',
  serverExternalPackages: ['pdfjs-dist', 'tesseract.js', '@tesseract.js-data/eng'],
  outputFileTracingIncludes: {
    '/api/rtr/ocr': [
      './node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
      './node_modules/tesseract.js/src/**/*',
      // The Node worker selects a native WASM binary at runtime based on CPU features.
      './node_modules/tesseract.js-core/tesseract-core*.wasm',
    ],
  },
  turbopack: {
    root: path.resolve(process.cwd()),
  },
  experimental: {
    optimizePackageImports: [
      'lucide-react',
      'recharts',
      '@base-ui/react',
      '@tanstack/react-table',
      '@dnd-kit/core',
      '@dnd-kit/sortable',
    ],
  },
  async redirects() {
    return [
      { source: '/dashboard/resumes', destination: '/dashboard/candidates', permanent: false },
      { source: '/jobs', destination: '/dashboard/jobs', permanent: false },
      { source: '/jobs/:id', destination: '/dashboard/jobs/:id', permanent: false },
    ];
  },
};

export default nextConfig;
