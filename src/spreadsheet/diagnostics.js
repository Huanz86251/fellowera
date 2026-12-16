export function worksheetIssue(issue, message, details) {
  return Object.assign(new Error(message), { issue, ...(details && { details }) });
}
