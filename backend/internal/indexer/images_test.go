package indexer

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/bluesky-social/jetstream-spaces/jetstream"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	gifCID = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy"
	jpgCID = "bafkreidg56eo7zynf6ihz4xb627vwoqf5idnevkmwp7sxc4tijg6xngbu4"
)

// imageEmbed is an embed as the sync stream delivers it: JSON-shaped, with
// numbers as float64 and the blob's CID as a $link.
func imageEmbed(cid, mime string, size float64, extra map[string]any) map[string]any {
	e := map[string]any{
		"$type": imageEmbedType,
		"image": map[string]any{"$type": "blob", "ref": map[string]any{"$link": cid}, "mimeType": mime, "size": size},
	}
	for k, v := range extra {
		e[k] = v
	}
	return e
}

func msgWith(text string, embeds ...any) map[string]any {
	m := msg(text)
	m["embeds"] = embeds
	return m
}

func TestParseImages(t *testing.T) {
	gif := imageEmbed(gifCID, "image/gif", 516111, map[string]any{"alt": "a party", "aspectRatio": map[string]any{"width": 220.0, "height": 124.0}})
	jpg := imageEmbed(jpgCID, "image/jpeg", 300000, nil)
	got := parseImages(msgWith("", gif, jpg))
	if len(got) != 2 || got[0].CID != gifCID || got[0].Alt != "a party" || got[0].AspectRatio == nil || got[0].AspectRatio.Width != 220 ||
		got[0].Size != 516111 || got[1].MimeType != "image/jpeg" || got[1].AspectRatio != nil {
		t.Fatalf("parseImages = %+v", got)
	}

	// Embeds that break the lexicon's limits are left out; the rest stay.
	skipped := []any{
		map[string]any{"$type": messageNSID + "#recordEmbed", "record": map[string]any{"uri": "x", "cid": jpgCID}},
		imageEmbed("not-a-cid", "image/jpeg", 1000, nil),
		imageEmbed(jpgCID, "video/mp4", 1000, nil),
		imageEmbed(jpgCID, "image/gif", 2_000_001, nil),
		imageEmbed(jpgCID, "image/gif", 0, nil),
		imageEmbed(jpgCID, "image/gif", 10.5, nil),
		"not an object",
	}
	if got := parseImages(msgWith("", append(skipped, jpg)...)); len(got) != 1 || got[0].CID != jpgCID {
		t.Fatalf("with invalid embeds = %+v; want only the valid image", got)
	}
	if got := parseImages(msg("no embeds")); got != nil {
		t.Fatalf("no embeds = %+v", got)
	}

	// A bad aspect ratio or alt is dropped, keeping the image.
	bad := imageEmbed(jpgCID, "image/jpeg", 1000, map[string]any{"alt": strings.Repeat("x", 10001), "aspectRatio": map[string]any{"width": 0.0, "height": 5.0}})
	if got := parseImages(msgWith("", bad)); len(got) != 1 || got[0].Alt != "" || got[0].AspectRatio != nil {
		t.Fatalf("bad alt and ratio = %+v", got)
	}

	// The legacy blob form, and no more than the lexicon's 10 embeds.
	legacy := map[string]any{"$type": imageEmbedType, "image": map[string]any{"cid": jpgCID, "mimeType": "image/png", "size": 10.0}}
	if got := parseImages(msgWith("", legacy)); len(got) != 1 || got[0].MimeType != "image/png" {
		t.Fatalf("legacy blob = %+v", got)
	}
	many := make([]any, 12)
	for i := range many {
		many[i] = jpg
	}
	if got := parseImages(msgWith("", many...)); len(got) != 10 {
		t.Fatalf("12 embeds gave %d images, want 10", len(got))
	}
}

func storedImages(t *testing.T, pool *pgxpool.Pool, rk string) []storedImage {
	t.Helper()
	var raw []byte
	if err := pool.QueryRow(context.Background(), `SELECT images FROM messages WHERE uri = $1`,
		space+"/"+alice+"/"+messageNSID+"/"+rk).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if raw == nil {
		return nil
	}
	var out []storedImage
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestImagesStored(t *testing.T) {
	ctx := context.Background()
	ix, pool := fixture(t)
	var changes []Change
	ix.cfg.OnChange = func(_ context.Context, cs []Change) { changes = append(changes, cs...) }
	a := rkey(5 * time.Minute)
	gif := imageEmbed(gifCID, "image/gif", 516111, map[string]any{"aspectRatio": map[string]any{"width": 220.0, "height": 124.0}})
	jpg := imageEmbed(jpgCID, "image/jpeg", 300000, nil)
	apply := func(evs ...jetstream.Event) {
		t.Helper()
		if err := ix.apply(ctx, evs, evs[len(evs)-1].Seq); err != nil {
			t.Fatal(err)
		}
	}

	// A photo-only message (empty text) with two images.
	created := ev(10, space, alice, jetstream.OpCreate, a, msgWith("", gif, jpg))
	apply(created)
	if imgs := storedImages(t, pool, a); len(imgs) != 2 || imgs[0].CID != gifCID || imgs[1].CID != jpgCID || imgs[0].AspectRatio.Height != 124 {
		t.Fatalf("stored = %+v", imgs)
	}

	// An edit of the text that keeps the images.
	apply(ev(11, space, alice, jetstream.OpUpdate, a, msgWith("look", gif, jpg)))
	if imgs := storedImages(t, pool, a); len(imgs) != 2 {
		t.Fatalf("after a text edit = %+v; want both images kept", imgs)
	}

	// An edit that only drops an image is still a change (the record's CID
	// is the same in these tests, as it isn't in life).
	changes = nil
	apply(ev(12, space, alice, jetstream.OpUpdate, a, msgWith("look", jpg)))
	if imgs := storedImages(t, pool, a); len(imgs) != 1 || imgs[0].CID != jpgCID {
		t.Fatalf("after dropping one = %+v", imgs)
	}
	if len(changes) != 1 || changes[0].Op != "update" {
		t.Fatalf("changes = %+v; want one update", changes)
	}

	// The same content again (a rebuild) changes nothing; an older seq is ignored.
	changes = nil
	apply(ev(13, space, alice, jetstream.OpUpdate, a, msgWith("look", jpg)))
	apply(created)
	if len(changes) != 0 {
		t.Fatalf("replays reported %+v", changes)
	}
	if imgs := storedImages(t, pool, a); len(imgs) != 1 {
		t.Fatalf("after replay = %+v", imgs)
	}

	// Deleting the message clears them.
	apply(ev(14, space, alice, jetstream.OpDelete, a, nil))
	if imgs := storedImages(t, pool, a); imgs != nil {
		t.Fatalf("after delete = %+v; want none", imgs)
	}
}
