import React from 'react';
import { JsonLd } from './JsonLd';

const site = {
  name: 'fishAI',
  url: 'https://fishai.shop',
  description: 'AI fish ID, logbook, insights, spot map, solunar, pressure, tackle assistant. the fishing app built around making the next cast smarter than the last one.',
};

const org = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'fishAI',
  url: site.url,
  description: site.description,
};

const software = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'fishAI',
  applicationCategory: 'SportsApplication',
  operatingSystem: 'iOS, Android, Web',
  description: site.description,
  offers: {
    '@type': 'Offer',
    price: '7.99',
    priceCurrency: 'CAD',
    description: 'FishAI Pro: AI catch-photo estimation; 7-day free trial, then $7.99 CAD/month',
  },
};

const faq = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: 'what does FishAI do?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'FishAI combines AI catch-photo estimates with a catch logbook, fishing spots, weather, solunar timing, tackle and fishing guides. Photo estimates are uncertain and should be checked against a physical measurement and current local rules.',
      },
    },
    {
      '@type': 'Question',
      name: 'does fishAI work offline?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Yes. The logbook, insights, and core tools work offline. Weather and AI vision require a connection.',
      },
    },
    {
      '@type': 'Question',
      name: 'is fishAI free?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'The core fishing tools are free. FishAI Pro covers AI catch-photo estimation and includes a 7-day trial, then $7.99 CAD per month. Confirm current terms in checkout before subscribing.',
      },
    },
  ],
};

export function GlobalSeo() {
  return (
    <>
      <JsonLd data={org} />
      <JsonLd data={software} />
      <JsonLd data={faq} />
    </>
  );
}
