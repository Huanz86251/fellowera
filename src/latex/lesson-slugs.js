// Shared by the editor's example importer and the static lesson routes.
export const lessonSlugs = [
  'first-document', 'equations', 'figures-tables', 'references',
  'troubleshooting', 'templates', 'ai-review',
];

export const learningPaths = ['learn/latex/', ...lessonSlugs.map(slug => 'learn/latex/' + slug + '/')];
