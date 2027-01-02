// Hand-written (gen.sh keeps it): lexgen turns a lexicon `unknown` into
// indigo's LexiconTypeDecoder, which only carries registered record types
// and drops fields it doesn't know. gen.sh swaps in RawRecord instead.

package bspoke

import (
	"encoding/json"
	"fmt"
	"io"

	cbg "github.com/whyrusleeping/cbor-gen"
)

// RawRecord is a record as its author wrote it, kept as its JSON bytes.
type RawRecord struct {
	JSON json.RawMessage
}

func (r *RawRecord) MarshalJSON() ([]byte, error) {
	if r == nil || len(r.JSON) == 0 {
		return []byte("null"), nil
	}
	return r.JSON, nil
}

func (r *RawRecord) UnmarshalJSON(b []byte) error {
	r.JSON = append(r.JSON[:0], b...)
	return nil
}

// CBOR only so the generated encoders of the types that hold one compile:
// views travel as JSON. The JSON goes in a byte string.
func (r *RawRecord) MarshalCBOR(w io.Writer) error {
	if r == nil {
		_, err := w.Write(cbg.CborNull)
		return err
	}
	cw := cbg.NewCborWriter(w)
	if err := cw.WriteMajorTypeHeader(cbg.MajByteString, uint64(len(r.JSON))); err != nil {
		return err
	}
	_, err := cw.Write(r.JSON)
	return err
}

func (r *RawRecord) UnmarshalCBOR(rd io.Reader) error {
	b, err := cbg.ReadByteArray(cbg.NewCborReader(rd), cbg.ByteArrayMaxLen)
	if err != nil {
		return fmt.Errorf("RawRecord: %w", err)
	}
	r.JSON = b
	return nil
}
