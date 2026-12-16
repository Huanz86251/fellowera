const maxDiagnosticText = 1_024;

export function boundedDiagnostic(message, fallback = 'Technical details are too long to display.') {
  return message?.length > maxDiagnosticText ? fallback : message;
}

export class StructuredIssue extends Error {
  constructor(issue, message, details) {
    super(message);
    this.issue = issue;
    if (details) this.details = details;
  }
}
