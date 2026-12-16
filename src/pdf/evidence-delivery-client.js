import { createFeatureLoader } from '../shared/feature-module.js';

export const loadEvidenceDelivery = createFeatureLoader('EvidencePdfDelivery', ['EvidencePdfDelivery'],
  () => import('./EvidencePdfDelivery.jsx'));

export const loadEvidencePageLayout = createFeatureLoader('EvidencePageLayout', ['saveReviewedPageLayout'],
  () => import('./evidence-delivery.js'));

export const loadEvidenceRevision = createFeatureLoader('EvidenceRevisionDraft', ['prepareEvidenceRevisionDraft', 'prepareEvidenceFormatting'],
  () => import('./evidence-revisions.js'));
