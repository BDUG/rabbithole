#!/usr/bin/env python3
"""Repeatable local SuiteDB sample; reports measurements, never a timing gate."""
import argparse
import concurrent.futures
import json
import random
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from codingagentlib import Database


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--documents', type=int, default=1000)
    parser.add_argument('--dimensions', type=int, default=128)
    parser.add_argument('--searches', type=int, default=20)
    args = parser.parse_args()
    if not 10 <= args.documents <= 10000 or not 1 <= args.dimensions <= 4096 or not 1 <= args.searches <= 1000:
        parser.error('Use 10..10000 documents, 1..4096 dimensions and 1..1000 searches')
    with tempfile.TemporaryDirectory(prefix='suitedb-benchmark-') as directory:
        store = Database(Path(directory) / 'load.sqlite')
        rng = random.Random(42)
        started = time.perf_counter()
        vector = None
        for batch in range(0, args.documents, 100):
            commands = []
            for identity in range(batch, min(batch+100, args.documents)):
                values = [rng.random() for _ in range(args.dimensions)]
                if identity == 0:
                    vector = values
                commands.append({'op':'put', 'namespace':'load', 'id':str(identity),
                                 'properties':{'text':'bounded local collection'}, 'vector':values})
            store.dispatch({'op':'batch','commands':commands})
        ingest = time.perf_counter() - started
        latencies = []
        for _ in range(args.searches):
            started = time.perf_counter()
            result = store.dispatch({'op': 'search', 'namespace': 'load', 'vector': vector, 'limit': 10})
            assert len(result['matches']) == 10
            assert result['matches'][0]['id'] == '0'
            latencies.append(time.perf_counter() - started)
        def write(index):
            return store.dispatch({'op': 'put', 'namespace': 'concurrent', 'id': str(index), 'expectedRevision': 0})
        started = time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            results = list(pool.map(write, range(100)))
        writes = time.perf_counter()-started
        started = time.perf_counter()
        for batch in range(0,args.documents,100):
            store.dispatch({'op':'batch','commands':[
                {'op':'link','namespace':'load','source':str(i),'target':str((i+1)%args.documents),'label':'next'}
                for i in range(batch,min(batch+100,args.documents))]})
        graph_ingest = time.perf_counter()-started
        neighborhood = store.dispatch({'op':'traverse','namespace':'load','id':'0','depth':8})
        assert neighborhood['ids'] == sorted(str(i) for i in range(9))
        started = time.perf_counter()
        backup = Path(directory)/'backup.sqlite'
        store.backup(backup)
        restored = Database.open_existing(backup)
        integrity = restored.check()
        assert integrity['documents'] == args.documents+100 and integrity['edges'] == args.documents
        assert restored.dispatch({'op':'search','namespace':'load','vector':vector})['matches'][0]['id']=='0'
        backup_seconds = time.perf_counter()-started
        ordered = sorted(latencies)
        print(json.dumps({'documents': args.documents, 'dimensions': args.dimensions, 'ingestSeconds': round(ingest, 3),
                          'searches': args.searches, 'meanSearchMs': round(sum(latencies)/len(latencies)*1000, 3),
                          'p95SearchMs': round(ordered[max(0, int(len(ordered)*.95)-1)]*1000,3),
                          'maxSearchMs': round(max(latencies)*1000, 3), 'concurrentWriters': 8,
                          'committedWrites': len(results), 'writeSeconds': round(writes, 3),
                          'graphEdges':args.documents,'graphIngestSeconds':round(graph_ingest,3),
                          'backupRestoreCheckSeconds':round(backup_seconds,3),'integrity':integrity}))



if __name__ == '__main__':
    main()
