// Run before loading the database or accepting any requests.
if (process.versions.node.split('.')[0] !== '24') {
  throw new Error('FellowEra requires Node.js 24 LTS. The running version is ' + process.versions.node + '.');
}
