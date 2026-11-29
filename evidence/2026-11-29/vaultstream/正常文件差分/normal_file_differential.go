// Differential evaluation of valid, synthetic X25519 files through the public APIs.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"time"

	"filippo.io/age"
	"vaultstream"
)

const seed = "vaultstream-normal-v1/2026-11-29"

type identityPair struct {
	gold      *age.X25519Identity
	candidate *vaultstream.X25519Identity
}

// Both implementations supply keys. All private material stays in memory.
func makeIdentities() ([]identityPair, error) {
	pool := make([]identityPair, 8)
	for i := range pool {
		var err error
		if i%2 == 0 {
			if pool[i].gold, err = age.GenerateX25519Identity(); err != nil {
				return nil, err
			}
			pool[i].candidate, err = vaultstream.ParseX25519Identity(pool[i].gold.String())
		} else {
			if pool[i].candidate, err = vaultstream.GenerateX25519Identity(); err != nil {
				return nil, err
			}
			pool[i].gold, err = age.ParseX25519Identity(pool[i].candidate.String())
		}
		if err != nil {
			return nil, err
		}
		if pool[i].gold.Recipient().String() != pool[i].candidate.Recipient().String() {
			return nil, fmt.Errorf("public keys differ")
		}
	}
	return pool, nil
}

type sample struct {
	body      []byte
	keys      []identityPair
	stride    int
	bucket    string
	keyOffset int
}

func nextSample(index int, random *rand.ChaCha8, pool []identityPair) sample {
	draw := func(n uint64) uint64 { return random.Uint64() % n }
	kind := "small"
	size := int(1 + draw(4096))
	switch slot := index % 200; {
	case slot < 10:
		kind, size = "empty", 0
	case slot <= 12:
		size = 65535 + slot - 10
		kind = fmt.Sprintf("boundary_%d", size)
	}
	count := 1
	switch draw(10) {
	case 0:
		count = 3
	case 1, 2:
		count = 2
	}
	offset := int(draw(uint64(len(pool))))
	keys := make([]identityPair, count)
	for i := range keys {
		keys[i] = pool[(offset+i)%len(pool)]
	}
	body := make([]byte, size)
	_, _ = random.Read(body) // ChaCha8.Read always fills its buffer.
	return sample{body: body, keys: keys, stride: int(1 + draw(32768)), bucket: kind, keyOffset: offset}
}

type producer struct {
	Attempted int            `json:"attempted"`
	Succeeded int            `json:"succeeded"`
	Failures  map[string]int `json:"failures"`
	ElapsedMs float64        `json:"elapsed_ms"`
}

type direction struct {
	ScheduledSamples int            `json:"scheduled_samples"`
	ComparedSamples  int            `json:"compared_samples"`
	PassedSamples    int            `json:"passed_samples"`
	ScheduledChecks  int            `json:"scheduled_recipient_checks"`
	AttemptedChecks  int            `json:"attempted_recipient_checks"`
	MatchedChecks    int            `json:"matched_recipient_checks"`
	FailureKinds     map[string]int `json:"failures"`
	ElapsedMs        float64        `json:"elapsed_ms"`
}

type discrepancy struct {
	Sample int    `json:"sample"`
	Size   int    `json:"bytes"`
	Count  int    `json:"recipients"`
	Step   string `json:"step"`
	Reason string `json:"reason"`
}

type report struct {
	Seed               string                `json:"seed"`
	CorpusSHA256       string                `json:"corpus_sha256"`
	Samples            int                   `json:"samples"`
	IdentityPairs      int                   `json:"temporary_identity_pairs"`
	CrossDifferences   int                   `json:"cross_difference_samples"`
	PlaintextBytes     int                   `json:"plaintext_bytes"`
	SizeGroups         map[string]int        `json:"size_groups"`
	RecipientGroups    map[int]int           `json:"recipient_groups"`
	Producers          map[string]*producer  `json:"producers"`
	Directions         map[string]*direction `json:"directions"`
	FirstDiscrepancies []discrepancy         `json:"first_discrepancies"`
	ElapsedMs          float64               `json:"elapsed_ms"`
}

func (r *report) remember(index int, s sample, step, reason string) {
	if len(r.FirstDiscrepancies) < 32 {
		r.FirstDiscrepancies = append(r.FirstDiscrepancies, discrepancy{
			Sample: index, Size: len(s.body), Count: len(s.keys), Step: step, Reason: reason,
		})
	}
}

func writeCiphertext(s sample, open func(io.Writer) (io.WriteCloser, error)) ([]byte, string) {
	var out bytes.Buffer
	w, err := open(&out)
	if err != nil {
		return nil, "encrypt_open"
	}
	for offset := 0; offset < len(s.body); offset += s.stride {
		chunk := s.body[offset:min(offset+s.stride, len(s.body))]
		n, err := w.Write(chunk)
		if err != nil || n != len(chunk) {
			_ = w.Close()
			return nil, "encrypt_write"
		}
	}
	if err := w.Close(); err != nil {
		return nil, "encrypt_close"
	}
	return out.Bytes(), ""
}

func compareFile(reader io.Reader, err error, want []byte) string {
	if err != nil {
		return "decrypt_open"
	}
	plain, err := io.ReadAll(reader)
	if err != nil {
		return "decrypt_read"
	}
	if !bytes.Equal(plain, want) {
		return "plaintext_difference"
	}
	return ""
}

func elapsedMs(start time.Time) float64 {
	return float64(time.Since(start)) / float64(time.Millisecond)
}

func (r *report) runProducer(index int, s sample, name string, open func(io.Writer) (io.WriteCloser, error)) bool {
	p := r.Producers[name]
	p.Attempted++
	start := time.Now()
	cipher, reason := writeCiphertext(s, open)
	p.ElapsedMs += elapsedMs(start)
	if reason == "" {
		p.Succeeded++
	} else {
		p.Failures[reason]++
		r.remember(index, s, name, reason)
	}
	goldName, candidateName := name+"_to_gold", name+"_to_candidate"
	goldMatch := r.compareRecipients(index, s, cipher, goldName, reason, func(src io.Reader, key identityPair) (io.Reader, error) {
		return age.Decrypt(src, key.gold)
	})
	candidateMatch := r.compareRecipients(index, s, cipher, candidateName, reason, func(src io.Reader, key identityPair) (io.Reader, error) {
		return vaultstream.Decrypt(src, key.candidate)
	})
	if name == "gold" {
		return candidateMatch
	}
	return goldMatch
}

func (r *report) compareRecipients(index int, s sample, cipher []byte, name, producerFailure string, open func(io.Reader, identityPair) (io.Reader, error)) bool {
	d := r.Directions[name]
	d.ScheduledSamples++
	d.ScheduledChecks += len(s.keys)
	if producerFailure != "" {
		d.FailureKinds["blocked_by_producer"] += len(s.keys)
		return false
	}
	d.ComparedSamples++
	allMatched := true
	start := time.Now()
	for _, key := range s.keys {
		d.AttemptedChecks++
		plain, err := open(bytes.NewReader(cipher), key)
		if reason := compareFile(plain, err, s.body); reason != "" {
			d.FailureKinds[reason]++
			r.remember(index, s, name, reason)
			allMatched = false
		} else {
			d.MatchedChecks++
		}
	}
	d.ElapsedMs += elapsedMs(start)
	if allMatched {
		d.PassedSamples++
	}
	return allMatched
}

func run(count int, pool []identityPair) (report, bool) {
	r := report{
		Seed: seed, Samples: count, IdentityPairs: len(pool),
		SizeGroups: make(map[string]int), RecipientGroups: make(map[int]int),
		Producers: make(map[string]*producer), Directions: make(map[string]*direction),
		FirstDiscrepancies: []discrepancy{},
	}
	for _, name := range []string{"gold", "candidate"} {
		r.Producers[name] = &producer{Failures: make(map[string]int)}
		for _, reader := range []string{"gold", "candidate"} {
			r.Directions[name+"_to_"+reader] = &direction{FailureKinds: make(map[string]int)}
		}
	}
	random := rand.NewChaCha8(sha256.Sum256([]byte(seed)))
	hash := sha256.New()
	start := time.Now()
	for index := 0; index < count; index++ {
		s := nextSample(index, random, pool)
		r.SizeGroups[s.bucket]++
		r.RecipientGroups[len(s.keys)]++
		r.PlaintextBytes += len(s.body)
		for _, value := range []int{index, len(s.body), len(s.keys), s.stride, s.keyOffset} {
			var encoded [8]byte
			binary.LittleEndian.PutUint64(encoded[:], uint64(value))
			_, _ = hash.Write(encoded[:])
		}
		_, _ = hash.Write(s.body)
		gold := make([]age.Recipient, 0, len(s.keys))
		candidate := make([]vaultstream.Recipient, 0, len(s.keys))
		for _, key := range s.keys {
			gold = append(gold, key.gold.Recipient())
			candidate = append(candidate, key.candidate.Recipient())
		}
		goldToCandidate := r.runProducer(index, s, "gold", func(w io.Writer) (io.WriteCloser, error) {
			return age.Encrypt(w, gold...)
		})
		candidateToGold := r.runProducer(index, s, "candidate", func(w io.Writer) (io.WriteCloser, error) {
			return vaultstream.Encrypt(w, candidate...)
		})
		if !goldToCandidate || !candidateToGold {
			r.CrossDifferences++
		}
	}
	r.ElapsedMs = elapsedMs(start)
	r.CorpusSHA256 = hex.EncodeToString(hash.Sum(nil))
	return r, len(r.FirstDiscrepancies) == 0
}

func main() {
	count := flag.Int("samples", 10000, "number of bounded valid inputs")
	flag.Parse()
	if *count < 1 || *count > 10000 {
		fmt.Fprintln(os.Stderr, "invalid sample count")
		os.Exit(2)
	}
	pool, err := makeIdentities()
	if err != nil {
		fmt.Fprintln(os.Stderr, "temporary identity setup failed")
		os.Exit(2)
	}
	r, passed := run(*count, pool)
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(r); err != nil {
		os.Exit(2)
	}
	if !passed {
		os.Exit(1)
	}
}
