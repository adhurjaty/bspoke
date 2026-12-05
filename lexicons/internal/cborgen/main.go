// Command cborgen writes bspoke/cbor_gen.go: DAG-CBOR encoders for every
// generated record and object type (listed in types_gen.go). Run by gen.sh.
package main

import (
	cbg "github.com/whyrusleeping/cbor-gen"
)

func main() {
	gen := cbg.Gen{MaxStringLength: 1_000_000}
	if err := gen.WriteMapEncodersToFile("bspoke/cbor_gen.go", "bspoke", types...); err != nil {
		panic(err)
	}
}
