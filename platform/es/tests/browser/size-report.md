# Browser SDK size baseline

The December 16, 2026 build measures both delivery formats with Node 24.12.0 and esbuild targeting ES2022. Each row covers one SDK bundle. The optional regex worker, external replay recorders, demo and source maps are excluded.

| Bundle | Minified | gzip -9 | Brotli -11 |
| --- | ---: | ---: | ---: |
| ES module (`browser.js`) | 353,858 B | 95,047 B | 80,525 B |
| Script tag (`browser.global.js`) | 354,279 B | 95,217 B | 80,707 B |

Compared with the previous October 31 ES module baseline (283,529 B minified, 77,633 B gzip), this build adds 17,414 B gzip. The script tag costs another 170 B gzip over the current ES module.

## ES module composition

The [raw size report](evidence/size-current.json) uses esbuild's `bytesInOutput` for approximate contributions to the minified ES module. Protobuf code accounts for about 40% of the bundle. The report now counts the FlatBuffers issue-report bindings and runtime separately.

| Code | Minified contribution |
| --- | ---: |
| Generated protobufs and protobuf runtime | 139,903 B |
| SDK core and other modules | 67,676 B |
| Workflow evaluation and matching | 44,754 B |
| Generated issue-report bindings and FlatBuffers runtime | 41,610 B |
| Storage | 27,322 B |
| Transport, uploader and wire encoding | 21,995 B |
| Sessions, buffer routing and filtering | 10,068 B |

Bundle glue accounts for the remaining bytes. The raw report also measures standalone subsystems. They share dependencies, so their sizes cannot be added together.

## Reproduce

For each CI run, `size.json` is available in the [browser evidence artifact](README.md#ci-evidence-and-git-baselines). The Git copy records the reference measurement. For a local run, follow the browser SDK build setup and run from `platform/es`.

```sh
npm run build -w @bitdrift/browser
mkdir -p test-results
node scripts/browser-size.mjs > test-results/size.json
```

The [performance report](performance-report.md) covers earlier builds. These bundle measurements do not update the browser stress results.
