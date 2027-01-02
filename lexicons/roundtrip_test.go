package lexicons_test

// Decodes realistic bspoke records from JSON into the generated Go types,
// round-trips them through DAG-CBOR, and checks the registered $types decode
// generically (as the backend's indexer will).

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
	"github.com/bluesky-social/indigo/atproto/atdata"
	"github.com/bluesky-social/indigo/atproto/lexicon"
	lexutil "github.com/bluesky-social/indigo/lex/util"
	cbg "github.com/whyrusleeping/cbor-gen"
)

const (
	space      = "at:space/did:plc:4l47hjzcimnaw32hda3bszem/social.bspoke.group/s1-test"
	messageURI = space + "/did:plc:chnico7jc2ks2x5roas632ka/social.bspoke.chat.message/3n3x7xqjtpc2e"
	cid        = "bafyreidg56eo7zynf6ihz4xb627vwoqf5idnevkmwp7sxc4tijg6xngbu4"
	now        = "2026-12-05T21:00:00.000Z"
	blobCID    = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy"
)

type record interface {
	cbg.CBORMarshaler
	cbg.CBORUnmarshaler
}

var cases = []struct {
	name string
	json string
	new  func() record
}{
	{"message", `{"$type":"social.bspoke.chat.message","text":"see @s1b","topic":"trip-planning",
		"facets":[{"index":{"byteStart":4,"byteEnd":8},"features":[{"$type":"app.bsky.richtext.facet#mention","did":"did:plc:chnico7jc2ks2x5roas632ka"}]}],
		"reply":{"root":{"uri":"` + messageURI + `","cid":"` + cid + `"},"parent":{"uri":"` + messageURI + `","cid":"` + cid + `"}},
		"embeds":[{"$type":"social.bspoke.chat.message#recordEmbed","record":{"uri":"` + messageURI + `","cid":"` + cid + `"}},
			{"$type":"social.bspoke.chat.message#imageEmbed","image":{"$type":"blob","ref":{"$link":"` + blobCID + `"},"mimeType":"image/gif","size":516111},
			"alt":"a party","aspectRatio":{"width":220,"height":124}}],
		"createdAt":"` + now + `"}`, func() record { return &bspoke.ChatMessage{} }},
	{"reaction", `{"$type":"social.bspoke.chat.reaction","subject":{"uri":"` + messageURI + `","cid":"` + cid + `"},"emoji":"🎉","createdAt":"` + now + `"}`,
		func() record { return &bspoke.ChatReaction{} }},
	{"profile", `{"$type":"social.bspoke.group.profile","name":"Tahoe trip","parent":"` + space + `","secret":true,"createdAt":"` + now + `"}`,
		func() record { return &bspoke.GroupProfile{} }},
	{"member", `{"$type":"social.bspoke.group.member","subject":"did:plc:chnico7jc2ks2x5roas632ka","roles":["3n3x7xqjtpc2e"],"joinedAt":"` + now + `"}`,
		func() record { return &bspoke.GroupMember{} }},
	{"subgroup", `{"$type":"social.bspoke.group.subgroup","space":"` + space + `","name":"Tahoe","createdAt":"` + now + `"}`,
		func() record { return &bspoke.GroupSubgroup{} }},
	{"topic", `{"$type":"social.bspoke.group.topic","name":"General","position":0,"createdAt":"` + now + `"}`,
		func() record { return &bspoke.GroupTopic{} }},
	{"role", `{"$type":"social.bspoke.group.role","name":"Admin","color":"#7c3aed","position":1,"permissions":["admin","moderate"],"createdAt":"` + now + `"}`,
		func() record { return &bspoke.GroupRole{} }},
	{"appInstall", `{"$type":"social.bspoke.group.appInstall","clientId":"https://polls.example/oauth-client-metadata.json","displayName":"Polls",
		"collections":["community.poll.*"],"defaultFor":["community.poll.poll"],"actions":["read","create"],
		"installedBy":"did:plc:chnico7jc2ks2x5roas632ka","installedAt":"` + now + `"}`, func() record { return &bspoke.GroupAppInstall{} }},
	{"viewer", `{"$type":"social.bspoke.viewer","name":"Big text","description":"Larger messages","apiVersion":0,
		"lexicons":[{"nsid":"social.bspoke.chat.message"},{"nsid":"social.bspoke.chat.reaction"}],"capabilities":{},
		"source":"https://github.com/maya/viewers/blob/main/big-text.html",
		"html":{"$type":"blob","ref":{"$link":"` + blobCID + `"},"mimeType":"text/html","size":31822},"createdAt":"` + now + `"}`,
		func() record { return &bspoke.Viewer{} }},
}

func TestRoundTrip(t *testing.T) {
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			fromJSON := c.new()
			if err := json.Unmarshal([]byte(c.json), fromJSON); err != nil {
				t.Fatalf("json: %v", err)
			}
			var buf bytes.Buffer
			if err := fromJSON.MarshalCBOR(&buf); err != nil {
				t.Fatalf("marshal cbor: %v", err)
			}
			fromCBOR := c.new()
			if err := fromCBOR.UnmarshalCBOR(bytes.NewReader(buf.Bytes())); err != nil {
				t.Fatalf("unmarshal cbor: %v", err)
			}
			if !reflect.DeepEqual(fromJSON, fromCBOR) {
				t.Fatalf("cbor round trip changed the record:\n json: %+v\n cbor: %+v", fromJSON, fromCBOR)
			}
			// Generic decode by $type, as an indexer sees records.
			v, err := lexutil.CborDecodeValue(buf.Bytes())
			if err != nil {
				t.Fatalf("generic decode: %v", err)
			}
			if reflect.TypeOf(v) != reflect.TypeOf(fromJSON) {
				t.Fatalf("generic decode gave %T, want %T", v, fromJSON)
			}
		})
	}
}

func TestMessageFields(t *testing.T) {
	var m bspoke.ChatMessage
	if err := json.Unmarshal([]byte(cases[0].json), &m); err != nil {
		t.Fatal(err)
	}
	if m.Reply.Parent.Uri != messageURI || *m.Topic != "trip-planning" || m.Embeds[0].ChatMessage_RecordEmbed == nil ||
		m.Facets[0].Features[0].RichtextFacet_Mention == nil {
		t.Fatalf("unexpected decode: %+v", m)
	}
}

// A message view with images, as getMessages and live updates send it.
func TestMessageViewImages(t *testing.T) {
	var v bspoke.ChatDefs_MessageView
	js := `{"uri":"` + messageURI + `","author":{"did":"did:plc:chnico7jc2ks2x5roas632ka","isMember":true},"text":"","topic":"general",
		"createdAt":"` + now + `","sentAt":"` + now + `",
		"images":[{"cid":"` + blobCID + `","mimeType":"image/gif","alt":"a party","aspectRatio":{"width":220,"height":124}},{"cid":"` + blobCID + `","mimeType":"image/jpeg"}]}`
	if err := json.Unmarshal([]byte(js), &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Images) != 2 || v.Images[0].Cid != blobCID || v.Images[0].AspectRatio.Width != 220 || *v.Images[0].Alt != "a party" ||
		v.Images[1].MimeType != "image/jpeg" || v.Images[1].AspectRatio != nil {
		t.Fatalf("unexpected decode: %+v", v)
	}
	out, err := json.Marshal(&v)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), `"reactions"`) {
		t.Fatalf("empty reactions should be left out: %s", out)
	}
}

// TestSchemasValidate loads every schema (ours plus the external ones in .lex/)
// into indigo's lexicon catalog, which checks the schema language strictly,
// then validates each test record against it, plus some that must fail.
func TestSchemasValidate(t *testing.T) {
	cat := lexicon.NewBaseCatalog()
	if err := cat.LoadDirectory(".lex"); err != nil {
		t.Fatalf("loading schemas: %v", err)
	}
	if _, err := cat.Resolve("social.bspoke.group"); err != nil {
		t.Fatalf("space type: %v", err)
	}
	check := func(nsid, js string) error {
		d, err := atdata.UnmarshalJSON([]byte(js))
		if err != nil {
			return err
		}
		return lexicon.ValidateRecord(cat, d, nsid, 0)
	}
	// indigo's validator (this version) only accepts at:// URIs for the
	// at-uri format; the PDS and the TypeScript validator also accept the
	// at:space/... URIs that space records are addressed by. Records holding
	// strongRefs to space records hit that gap. Remove entries as indigo
	// catches up (the test fails when one starts validating).
	indigoSpaceURIGap := map[string]bool{"message": true, "reaction": true}
	for _, c := range cases {
		var head struct {
			Type string `json:"$type"`
		}
		_ = json.Unmarshal([]byte(c.json), &head)
		err := check(head.Type, c.json)
		switch {
		case indigoSpaceURIGap[c.name] && err == nil:
			t.Errorf("%s now validates in indigo: remove it from indigoSpaceURIGap", c.name)
		case indigoSpaceURIGap[c.name] && !strings.Contains(err.Error(), "AT-URI syntax"):
			t.Errorf("%s: unexpected error: %v", c.name, err)
		case !indigoSpaceURIGap[c.name] && err != nil:
			t.Errorf("%s should validate: %v", c.name, err)
		}
	}
	bad := map[string][2]string{
		"topic with spaces": {"social.bspoke.chat.message", `{"$type":"social.bspoke.chat.message","text":"x","topic":"has spaces","createdAt":"` + now + `"}`},
		"missing createdAt": {"social.bspoke.chat.message", `{"$type":"social.bspoke.chat.message","text":"x"}`},
		"two emoji":         {"social.bspoke.chat.reaction", `{"$type":"social.bspoke.chat.reaction","subject":{"uri":"` + messageURI + `","cid":"` + cid + `"},"emoji":"🎉🎉","createdAt":"` + now + `"}`},
		"parent not space":  {"social.bspoke.group.profile", `{"$type":"social.bspoke.group.profile","name":"x","parent":"https://x","createdAt":"` + now + `"}`},
		"member not a DID":  {"social.bspoke.group.member", `{"$type":"social.bspoke.group.member","subject":"alice","joinedAt":"` + now + `"}`},
		"viewer, no lexicons": {"social.bspoke.viewer", `{"$type":"social.bspoke.viewer","name":"x","apiVersion":0,"lexicons":[],
			"html":{"$type":"blob","ref":{"$link":"` + blobCID + `"},"mimeType":"text/html","size":10},"createdAt":"` + now + `"}`},
		"viewer, lexicon not an NSID": {"social.bspoke.viewer", `{"$type":"social.bspoke.viewer","name":"x","apiVersion":0,"lexicons":[{"nsid":"chat"}],
			"html":{"$type":"blob","ref":{"$link":"` + blobCID + `"},"mimeType":"text/html","size":10},"createdAt":"` + now + `"}`},
		"viewer, no html": {"social.bspoke.viewer", `{"$type":"social.bspoke.viewer","name":"x","apiVersion":0,"lexicons":[{"nsid":"social.bspoke.chat.message"}],"createdAt":"` + now + `"}`},
		"viewer, negative api": {"social.bspoke.viewer", `{"$type":"social.bspoke.viewer","name":"x","apiVersion":-1,"lexicons":[{"nsid":"social.bspoke.chat.message"}],
			"html":{"$type":"blob","ref":{"$link":"` + blobCID + `"},"mimeType":"text/html","size":10},"createdAt":"` + now + `"}`},
	}
	for name, b := range bad {
		if err := check(b[0], b[1]); err == nil {
			t.Errorf("%s: expected a validation error", name)
		}
	}
}

// messageView.record is served exactly as written, fields we don't know included.
func TestMessageViewRecordAsWritten(t *testing.T) {
	rec := `{"$type":"social.bspoke.chat.message","text":"hi","facets":[{"index":{"byteStart":0,"byteEnd":2}}],"fromANewerApp":{"x":1}}`
	v := bspoke.ChatDefs_MessageView{Uri: "at:space/x", Text: "hi", Record: &bspoke.RawRecord{JSON: json.RawMessage(rec)}}
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(b, []byte(`"record":`+rec)) {
		t.Fatalf("record not verbatim: %s", b)
	}
	var back bspoke.ChatDefs_MessageView
	if err := json.Unmarshal(b, &back); err != nil || string(back.Record.JSON) != rec {
		t.Fatalf("decoded record = %v, %v", back.Record, err)
	}
	none, _ := json.Marshal(bspoke.ChatDefs_MessageView{Uri: "at:space/x"})
	if bytes.Contains(none, []byte("record")) {
		t.Fatalf("a view without a record has one: %s", none)
	}
	var buf bytes.Buffer
	if err := v.MarshalCBOR(&buf); err != nil {
		t.Fatal(err)
	}
	var fromCBOR bspoke.ChatDefs_MessageView
	if err := fromCBOR.UnmarshalCBOR(&buf); err != nil || string(fromCBOR.Record.JSON) != rec {
		t.Fatalf("CBOR round trip: %v, %v", fromCBOR.Record, err)
	}
}
