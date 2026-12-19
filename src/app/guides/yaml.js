export default {
  'yaml-json': {
    title: 'Convert YAML to JSON and JSON to YAML Online | FellowEra',
    description: 'Convert YAML to JSON or JSON to YAML in your browser. Check OpenAPI response codes, merged settings and multi-document manifests before saving.',
    updated: '2026-12-19',
    sections: [
      {
        heading: 'Convert an OpenAPI response and check the status codes',
        paragraphs: [
          'Suppose you need a JSON example for an order lookup. The API spec describes both a successful lookup and a missing order. Paste just the responses block below to see how the status codes will appear in JSON.',
        ],
        example: 'responses:\n  200:\n    description: Order found\n  404:\n    description: Order not found',
        steps: [
          'Select “YAML → JSON” and paste the block, or choose “Open file” for a .yaml or .yml file.',
          'Choose “Convert to JSON”. Check that “Order found” appears under "200" and “Order not found” under "404". JSON requires quotes around every object key.',
          'Choose “Copy” to paste the example into your documentation or “Download JSON” to save a file.',
        ],
      },
      {
        heading: 'Find two keys that would become the same name',
        paragraphs: [
          'Try changing 404 to "200" in the example. The bare number 200 and the string "200" would both land in the same JSON field. Conversion stops so you can decide which entry to keep.',
          'Click the line and column in the error message to jump to the second key. Restore 404 and convert again. When editing an OpenAPI file, quote response codes in the original YAML so other readers also treat them as text.',
        ],
      },
      {
        heading: 'Check which settings a service inherits',
        paragraphs: [
          'Here the worker copies the default image and overrides the restart policy. The ampersand names the defaults and the asterisk refers back to them. The merge key << brings those fields into the worker.',
        ],
        example: 'x-defaults: &base\n  image: redis:7\n  restart: always\nservices:\n  worker:\n    <<: *base\n    restart: on-failure',
        steps: [
          'Convert the example. Under services, find worker and check that image is "redis:7" and restart is "on-failure".',
          'Remove the last line and convert again. The worker now inherits "always". Keep the YAML source if you want future edits to the defaults to reach every service.',
        ],
      },
      {
        heading: 'Read a Kubernetes file with several documents',
        paragraphs: [
          'A manifest can contain a ConfigMap and a Deployment separated by a line containing three dashes (---). The converter places each document in a JSON array in file order. Check the kind and metadata.name of each item before copying it.',
          'If a command expects one resource, convert that document on its own. Converting the whole array back to YAML produces a single list. The original document separators are lost.',
        ],
      },
      {
        heading: 'Convert JSON back to YAML without losing leading zeros',
        paragraphs: [
          'Select “JSON → YAML”, paste the object below and choose “Convert to YAML”. The station code stays quoted, including both leading zeros. The reading stays numeric. For a quick return trip, choose “Use result as input” and convert again.',
        ],
        example: '{"station":"0042","reading":1.25,"active":true}',
      },
    ],
    faq: [
      ['Does my file leave my device?', 'Conversion runs in your browser. Open one UTF-8 file up to 2 MiB. Large alias expansions can exceed the 8 MiB output limit.'],
      ['Why did “off” stay in quotes?', 'YAML 1.2 reads off as text. With a %YAML 1.1 directive followed by --- on the next line, an unquoted off becomes false. Quote identifiers to keep them as text.'],
      ['What happens to !Ref?', 'A value such as !Ref Bucket becomes {"!Ref":"Bucket"}. The converter never looks up the resource. The JSON object keeps the tag name as data.'],
      ['Can I recover comments from the JSON?', 'JSON has no place for YAML comments. Keep your original file for comments, anchors and layout.'],
      ['Will a long account number stay exact?', 'The converter preserves the digits. Some JSON readers round large numbers. Use a quoted string for account numbers and other identifiers.'],
    ],
    related: ['json-validator', 'json-viewer', 'json-diff'],
  },
};
