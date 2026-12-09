type NodeLike = {
  readonly '@type': ReadonlySet<string>;
};

/** "@type" must contain at least 1 value, it could be emptied in-place by userland. */
export default function assertAtTypeNotEmpty(node: NodeLike): void {
  if (!node['@type'].size) {
    throw new Error('"@type" must contain at least 1 value');
  }
}
