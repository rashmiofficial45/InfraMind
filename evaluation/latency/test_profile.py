"""Run offline with python3 -B -m unittest discover -s evaluation/latency."""
import json
import unittest

from evaluation.latency.profile import EVAL, cohort, detail, driver, labels, percentiles, report, stage, total


class ProfileTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        data = EVAL.parent / 'docs/benchmarks/oracle-2.4-final.jsonl'
        cls.records = [json.loads(line) for line in data.read_text().splitlines()]
        cls.names = labels()

    def test_nearest_rank_and_sample_limits(self):
        self.assertEqual(percentiles([None] * 10), '— / — / — / —')
        self.assertEqual(percentiles([0, 4, None]), '2 / — / — / —')
        self.assertEqual(percentiles(range(1, 11)), '5.5 / 9 / — / —')
        self.assertEqual(percentiles(range(1, 21)), '10.5 / 18 / 19 / —')
        self.assertEqual(percentiles(range(100, 0, -1)), '50.5 / 90 / 95 / 99')

    def test_reference_replay(self):
        text = report(self.records, self.names)
        self.assertIn('| Matched | 330 | 304.53 / 24629.34 / 42941.04 / 59103.05 |', text)
        self.assertIn('**research/W49** at 42941.04 ms', text)
        self.assertIn('37 | 14705 / 404 | 1829.88', text)
        self.assertIn('24 prefill, 8 before event, 1 other', text)
        self.assertIn('| Exposed | 44 | 1335.69 / 65335.35 / 73302.62 / — |', text)
        self.assertNotIn('Fresh workload', text)

    def test_keep_later_workload_separate(self):
        # Synthetic row only. Never inspect the frozen fresh questions.
        fresh = dict(self.records[0], suite='generalization', id='Z1', answer='no raw output')
        text = report(self.records + [fresh], dict(self.names, generalization={'Z1': 'test'}))
        self.assertIn('| Fresh | 1 |', text)
        self.assertIn('| Matched | 330 |', text)
        self.assertNotIn('no raw output', text)
        with self.assertRaises(ValueError):
            report(self.records + [fresh], self.names)

    def test_missing_duplicate_or_wrong_id_cannot_replace_a_case(self):
        for rows in (self.records[:-1], self.records + [self.records[0]],
                     self.records[1:] + [dict(self.records[0], id='D99')]):
            with self.assertRaises(ValueError):
                report(rows, self.names)

    def test_reject_simulations_and_invalid_timings(self):
        for bad in [dict(controlled=True), dict(total=None), dict(first=-1),
                    dict(embedding=float('nan')), dict(calls=[dict(tokens=True)])]:
            with self.assertRaises(ValueError):
                report([dict(self.records[0], **bad)] + self.records[1:], self.names)

    def test_multiple_calls_missing_data_and_repeated_stages(self):
        calls = [{'tokens': 2}, {'tokens': 3, 'modelLoadMs': 9}]
        self.assertEqual(total(calls, 'tokens'), 5)
        self.assertIsNone(total(calls, 'modelLoadMs'))
        r = dict(self.records[0], calls=calls,
                 stages=[['Article retrieval', 0], ['Article retrieval', 17]])
        self.assertEqual(stage(r, 'Article retrieval'), 17)
        self.assertIsNone(stage(r, 'Other metric'))
        self.assertIn('2/—/5', detail(r, self.names))

    def test_delayed_event_is_not_evidence_of_retry(self):
        row = dict(self.records[0], total=5000, event=4000)
        self.assertEqual(driver(row), 'before event')
        self.assertEqual(driver(dict(row, retryMs=3500)), 'retry delay')
        self.assertEqual(driver(dict(row, event=None)), 'other')
        self.assertEqual(driver(dict(row, calls=[dict(promptEvalMs=3000)])), 'prefill')

    def test_transfer_sets_are_separate_and_cannot_replace_exposed_cases(self):
        fresh = dict(self.records[0], suite='generalization', id='Z1')
        follow = [dict(fresh, suite='transfer', id=f'H{i:02d}') for i in range(1, 13)]
        categories = dict(self.names, generalization={'Z1': 'test'})
        text = report(self.records + [fresh] + follow, categories)
        self.assertIn('| G (exposed) | 1 |', text)
        self.assertIn('| Transfer | 12 |', text)
        with self.assertRaises(ValueError):
            report(self.records + [fresh] + follow[:-1], categories)

    def test_eligibility_errors_differ_from_response_grades(self):
        from evaluation.latency.compare25 import summarize
        rows = [dict(self.records[0], id=str(i), path=p, total=t, calls=[])
                for i, (p, t) in enumerate([('fast', 1700), ('fast', 10), ('deep', 65), ('balanced', 50)])]
        ref = {str(i): {'eligible': i in (0, 2)} for i in range(4)}
        result = summarize('test', 'G', rows, ref)
        self.assertEqual(result[3:5], ['57.50', '1700.00'])
        self.assertEqual(result[-6:], [1, 1, 1, 1, '50.00', '50.00'])

    def test_rejection_does_not_inflate_no_generation_results(self):
        row = next(r for r in self.records if r['id'] == 'U37')
        self.assertEqual(cohort(row), 'unclassified')


if __name__ == '__main__':
    unittest.main()
