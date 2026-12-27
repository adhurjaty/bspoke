package indexer

import (
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/rivo/uniseg"
)

const (
	imageEmbedType = messageNSID + "#imageEmbed"
	maxImageSize   = 2_000_000 // imageEmbed.image's maxSize
	maxEmbeds      = 10        // message.embeds' maxLength
)

// storedImage is one row of messages.images: the API's imageView plus the
// blob's size.
type storedImage struct {
	CID         string       `json:"cid"`
	MimeType    string       `json:"mimeType"`
	Alt         string       `json:"alt,omitempty"`
	AspectRatio *aspectRatio `json:"aspectRatio,omitempty"`
	Size        int64        `json:"size"`
}

type aspectRatio struct {
	Width  int64 `json:"width"`
	Height int64 `json:"height"`
}

// parseImages reads a message record's image embeds, in order, as the sync
// stream delivers them (JSON, blob refs as {"$link": cid}). An embed that
// breaks the lexicon's limits is left out, not the message: the text still
// counts. Nil when there are none.
func parseImages(rec map[string]any) []storedImage {
	embeds, _ := rec["embeds"].([]any)
	if len(embeds) > maxEmbeds {
		embeds = embeds[:maxEmbeds]
	}
	var out []storedImage
	for _, e := range embeds {
		m, _ := e.(map[string]any)
		if t, _ := m["$type"].(string); t != imageEmbedType {
			continue
		}
		img, ok := parseImage(m)
		if ok {
			out = append(out, img)
		}
	}
	return out
}

func parseImage(embed map[string]any) (storedImage, bool) {
	blob, _ := embed["image"].(map[string]any)
	var cid string
	if ref, ok := blob["ref"].(map[string]any); ok {
		cid, _ = ref["$link"].(string)
	} else {
		cid, _ = blob["cid"].(string) // the legacy blob form
	}
	if _, err := syntax.ParseCID(cid); err != nil {
		return storedImage{}, false
	}
	mime, _ := blob["mimeType"].(string)
	if !strings.HasPrefix(mime, "image/") || len(mime) > 128 {
		return storedImage{}, false
	}
	size, ok := number(blob["size"])
	if !ok || size < 1 || size > maxImageSize {
		return storedImage{}, false
	}
	img := storedImage{CID: cid, MimeType: mime, Size: size}
	if alt, _ := embed["alt"].(string); alt != "" && len(alt) <= 10000 && utf8.ValidString(alt) && uniseg.GraphemeClusterCount(alt) <= 1000 {
		img.Alt = alt
	}
	if ar, ok := embed["aspectRatio"].(map[string]any); ok {
		w, wok := number(ar["width"])
		h, hok := number(ar["height"])
		if wok && hok && w >= 1 && h >= 1 {
			img.AspectRatio = &aspectRatio{Width: w, Height: h}
		}
	}
	return img, true
}

// number reads a whole JSON number (a float64 from encoding/json, or an
// int64 from a test).
func number(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		if n != float64(int64(n)) {
			return 0, false
		}
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case json.Number:
		i, err := n.Int64()
		return i, err == nil
	}
	return 0, false
}

// imagesJSON is the messages.images value: nil (SQL NULL) for none.
func imagesJSON(imgs []storedImage) []byte {
	if len(imgs) == 0 {
		return nil
	}
	b, _ := json.Marshal(imgs)
	return b
}
