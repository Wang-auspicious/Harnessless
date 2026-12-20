import {createRequire} from 'node:module';
import type {Readable} from 'node:stream';
import type {TestArtifact} from '../../../shared/testing-types.ts';

type Entry = {fileName: string; uncompressedSize: number};
type Zip = {
  on(event: 'entry', callback: (entry: Entry) => void): void;
  once(event: 'error' | 'end', callback: () => void): void;
  readEntry(): void;
  close(): void;
  openReadStream(
    entry: Entry,
    callback: (err: unknown, stream: Readable) => void,
  ): void;
};

// Read only browser identification from the trace. Never extract paths or forward raw network records.
export async function browserTraceVersion(artifacts: readonly TestArtifact[]) {
  const trace = artifacts.find(
    f => f.mediaType === 'application/zip' && f.name.endsWith('trace.zip'),
  );
  if (!trace || trace.size > 8 * 1024 * 1024) return;
  const {yauzl} = createRequire(import.meta.url)(
    'playwright-core/lib/zipBundle',
  ) as {
    yauzl: {
      fromBuffer(
        bytes: Buffer,
        options: {lazyEntries: true},
        cb: (err: unknown, file: Zip) => void,
      ): void;
    };
  };
  return new Promise<string | undefined>(resolve => {
    yauzl.fromBuffer(
      Buffer.from(trace.base64, 'base64'),
      {lazyEntries: true},
      (error, zip) => {
        if (error) return resolve(undefined);
        let left = 512;
        const done = (version?: string) => {
          resolve(version);
          zip.close();
        };
        zip.once('error', () => done());
        zip.once('end', () => resolve(undefined));
        zip.on('entry', entry => {
          if (--left < 0) return done();
          if (
            !/^(?:\d+-)?trace\.network$/.test(entry.fileName) ||
            !entry.uncompressedSize
          )
            return zip.readEntry();
          if (entry.uncompressedSize > 4 * 1024 * 1024) return done();
          zip.openReadStream(entry, (err, stream) => {
            if (err) return done();
            let head = '';
            stream.setEncoding('utf8');
            stream.on('error', () => done());
            stream.on('data', (chunk: string) => {
              head += chunk.slice(0, 65536 - head.length);
              const ua =
                /"name"\s*:\s*"user-agent"\s*,\s*"value"\s*:\s*"[^"\r\n]{0,400}?\b((?:HeadlessChrome|Chrome|Firefox|Version)\/\d+(?:\.\d+){1,4})\b/i.exec(
                  head,
                )?.[1];
              if (ua || head.length >= 65536) {
                stream.destroy();
                done(ua);
              }
            });
            stream.once('end', () => done());
          });
        });
        zip.readEntry();
      },
    );
  });
}
