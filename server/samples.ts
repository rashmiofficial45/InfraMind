export const runbooks = [
  {
    key: 'linux-cpu',
    title: 'Linux CPU troubleshooting — synthetic runbook',
    text: 'CPU utilization: Use uptime to inspect load averages and compare them with CPU count. Use top or ps to identify resource-intensive processes. Review recent changes and scheduled jobs. Check memory pressure and I/O wait. Escalate persistent high utilization to the service owner with timestamps and observed processes.',
    queries: [
      'Which read-only checks help investigate sustained high Linux CPU utilization?',
      'What can I compare a Linux load average with to interpret it?',
      'How can I identify the process using the most CPU?',
      'Which measurements distinguish CPU pressure from I/O wait?',
      'What observations do I record before escalating persistent CPU load?',
      'Could scheduled jobs explain a sudden rise in CPU utilization?',
    ],
  },
  {
    key: 'disk-capacity',
    title: 'Disk capacity — synthetic runbook',
    text: 'Disk capacity: Use df -h to identify full filesystems. Use du to find large directories on the affected filesystem. Review log rotation and temporary file policies. Escalate to the storage owner and record free space before and after approved remediation.',
    queries: [
      'What should I check when disk usage is high and a filesystem is full?',
      'Which read-only command lists filesystem capacity?',
      'How do I identify the largest directories on a full disk?',
      'Where do I look for accumulated log files when storage is nearly full?',
      'What should I record before and after a disk cleanup?',
      'Who should receive an escalation when filesystem capacity runs out?',
    ],
  },
  {
    key: 'http-502',
    title: 'HTTP 502 — synthetic runbook',
    text: 'HTTP 502 Bad Gateway: Check the reverse proxy error logs and confirm the upstream backend is running. Verify upstream host, port, connectivity, DNS and timeouts. Review recent deployments. Escalate with the request timestamp and correlation ID.',
    queries: [
      'How do I troubleshoot an HTTP 502 Bad Gateway from a reverse proxy?',
      'Which logs are the first place to inspect a Bad Gateway error?',
      'How should I check whether the upstream backend is reachable?',
      'What metadata helps an on-call engineer investigate a failed gateway request?',
      'Can a backend deployment explain when 502 responses started?',
      'What DNS, port and timeout checks help identify a failing upstream?',
    ],
  },
  {
    key: 'tls-expiry',
    title: 'TLS certificate expiry — synthetic runbook',
    text: 'TLS certificate expiry: Inspect the presented certificate and its validity period. Compare the certificate subject alternative names to the requested hostname. Check the issuing chain and the renewal job status. Record the certificate fingerprint and expiry date before escalation.',
    queries: [
      'How can I confirm that a TLS certificate is expiring and matches its hostname?',
      'Where do I find the expiration date on a presented certificate?',
      'What fields identify the hostnames a TLS certificate covers?',
      'How can I verify which chain issued a certificate?',
      'What evidence should I collect when escalating an expired certificate?',
      'What scheduled task should I check if a certificate was not rotated?',
    ],
  },
] as const;

export const unrelatedQuestions = [
  'What is the reimbursement limit for train tickets?',
  'Where do I submit a vacation request?',
  'How long should sourdough dough rise?',
  'What is the returning policy for a winter coat?',
  'Who approves an invoice from an office vendor?',
  'How are holiday calendars determined for payroll?',
];
