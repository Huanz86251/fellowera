function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Recheck the pinned PDF.js annotation resource adapter.');
  return source.replace(before, after);
}

export function pdfJsAnnotationResources() {
  return {
    name: 'pdfjs-annotation-resources',
    enforce: 'pre',
    transform(source, id) {
      if (id.includes('?worker&url') || !/\/pdfjs-dist\/(?:legacy\/)?build\/pdf\.worker\.mjs$/u.test(id.replaceAll('\\', '/').split('?')[0])) return;
      const dispatch = '    const opListPromises = [];\n    for (const annotation of annotations)';
      source = replaceOnce(source, dispatch, `    const opListPromises = [];
    if (this.resources instanceof Dict && this.resources.size) {
      partialEvaluator.fellowEraAnnotationResources = { page: this.resources, scopes: new WeakMap() };
    }
    for (const annotation of annotations)`);

      const load = '  async loadResources(keys, appearance) {\n    const resources = await appearance.dict.getAsync("Resources");';
      source = replaceOnce(source, load, `  async loadResources(keys, appearance, pageResources) {
    const resources = await appearance.dict.getAsync("Resources");
    if (resources == null && pageResources) return pageResources;`);
      const annotation = '    const resources = await this.loadResources(RESOURCES_KEYS_OPERATOR_LIST, appearance);';
      source = replaceOnce(source, annotation, `    const resources = await this.loadResources(RESOURCES_KEYS_OPERATOR_LIST, appearance, evaluator.fellowEraAnnotationResources?.page);`);

      // A resource-less child Form can read from the page. Keep the enclosing Form's names first.
      const form = '    const localResources = dict.get("Resources");\n    if (group)';
      source = replaceOnce(source, form, `    const localResources = dict.get("Resources");
    let formResources = localResources instanceof Dict ? localResources : resources;
    const annotationResources = this.fellowEraAnnotationResources;
    if (annotationResources && resources instanceof Dict && localResources == null && resources !== annotationResources.page) {
      const { page, scopes } = annotationResources;
      formResources = scopes.get(resources);
      if (!formResources) {
        const resolveCategories = (dictionary) => {
          const resolved = new Dict(this.xref);
          for (const key of RESOURCES_KEYS_OPERATOR_LIST) {
            if (!dictionary.has(key) || dictionary.getRaw(key) === null) continue;
            let category = dictionary.get(key);
            if (category instanceof Dict) {
              const original = category;
              // A direct PDF null entry is equivalent to an absent name.
              for (const [alias, value] of original.getRawEntries()) {
                if (value !== null) continue;
                if (category === original) category = original.clone();
                category.delete(alias);
              }
            }
            resolved.set(key, category);
          }
          return resolved;
        };
        formResources = Dict.merge({ xref: this.xref, dictArray: [resolveCategories(resources), resolveCategories(page)], mergeSubDicts: true });
        scopes.set(resources, formResources);
        scopes.set(formResources, formResources);
      }
    }
    if (group)`);
      return replaceOnce(source, '      resources: localResources instanceof Dict ? localResources : resources,\n      operatorList: newOpList,',
        '      resources: formResources,\n      operatorList: newOpList,');
    },
  };
}
