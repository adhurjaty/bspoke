package groups

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/ipfs/go-cid"

	"github.com/adhurjaty/bspoke/lexicons/bspoke"
)

func encoded(t *testing.T, side int, enc func(*bytes.Buffer, image.Image) error) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, side, side))
	img.Set(1, 1, color.RGBA{200, 80, 40, 255})
	var b bytes.Buffer
	if err := enc(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func pngOf(t *testing.T, side int) []byte {
	return encoded(t, side, func(b *bytes.Buffer, i image.Image) error { return png.Encode(b, i) })
}

func TestIconType(t *testing.T) {
	jpg := encoded(t, 512, func(b *bytes.Buffer, i image.Image) error { return jpeg.Encode(b, i, nil) })
	webp := append([]byte("RIFF\x24\x00\x00\x00WEBPVP8 "), make([]byte, 24)...)
	for _, c := range []struct {
		data []byte
		want string
	}{{pngOf(t, 512), "image/png"}, {jpg, "image/jpeg"}, {webp, "image/webp"}} {
		if got, err := IconType(c.data); err != nil || got != c.want {
			t.Errorf("IconType = %q, %v; want %q", got, err, c.want)
		}
	}
	gifData := encoded(t, 16, func(b *bytes.Buffer, i image.Image) error { return gif.Encode(b, i, nil) })
	for name, data := range map[string][]byte{
		"empty":     nil,
		"gif":       gifData,
		"svg":       []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`),
		"too wide":  pngOf(t, maxIconSide+1),
		"too large": append(pngOf(t, 8), make([]byte, maxIconSize)...),
		"truncated": pngOf(t, 512)[:20],
	} {
		if _, err := IconType(data); !errors.Is(err, ErrInvalidImage) {
			t.Errorf("%s: err = %v, want ErrInvalidImage", name, err)
		}
	}
}

func TestIcons(t *testing.T) {
	ctx := context.Background()
	s, f, space := groupWithMembers(t) // owner, other, third
	icon := pngOf(t, 64)

	g, err := s.SetIcon(ctx, owner, space, icon)
	if err != nil {
		t.Fatal(err)
	}
	if g.Icon == nil || g.MemberCount == nil || *g.MemberCount != 3 {
		t.Fatalf("view = %+v; want an icon and 3 members", g)
	}
	c, err := cid.Decode(*g.Icon)
	if err != nil {
		t.Fatal(err)
	}
	prof, _ := f.records[space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
	if prof == nil || prof.Icon == nil || cid.Cid(prof.Icon.Ref) != c || prof.Icon.MimeType != "image/png" || prof.Icon.Size != int64(len(icon)) || prof.Name != "Hikers" {
		t.Fatalf("profile = %+v; want the icon blob alongside the name", prof)
	}
	if list, err := s.List(ctx, other); err != nil || list[0].Icon == nil || *list[0].Icon != *g.Icon {
		t.Fatalf("list = %+v, %v; want the icon", list, err)
	}

	// Renaming keeps the icon in the record.
	if u, err := s.Update(ctx, owner, space, "Renamed", ""); err != nil || u.Icon == nil {
		t.Fatalf("update = %+v, %v; want the icon kept", u, err)
	}
	if prof, _ := f.records[space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile); prof.Icon == nil || prof.Name != "Renamed" {
		t.Fatalf("profile after rename = %+v; want the icon kept", prof)
	}

	// Members may load it; strangers and other CIDs get nothing.
	if _, err := s.iconFor(ctx, third, space, c); err != nil {
		t.Fatalf("member: %v", err)
	}
	if _, err := s.iconFor(ctx, "did:plc:stranger00000000000000000", space, c); !errors.Is(err, ErrIconNotFound) {
		t.Fatalf("stranger: err = %v, want ErrIconNotFound", err)
	}
	wrong, _ := cid.Decode("bafkreie7q3iidccmpvszul7kudcvvuavuo7u6gzlbobczuk5nqk3b4akba")
	if _, err := s.iconFor(ctx, third, space, wrong); !errors.Is(err, ErrIconNotFound) {
		t.Fatalf("wrong cid: err = %v, want ErrIconNotFound", err)
	}

	if _, err := s.SetIcon(ctx, third, space, icon); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member SetIcon: err = %v, want ErrNotOwner", err)
	}
	if _, err := s.SetIcon(ctx, "did:plc:stranger00000000000000000", space, icon); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("stranger SetIcon: err = %v, want ErrGroupNotFound", err)
	}
	if _, err := s.SetIcon(ctx, owner, space, []byte("GIF89a")); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("gif: err = %v, want ErrInvalidImage", err)
	}

	// A failed record write leaves the old icon on the row; a retry works.
	f.failOnce = "PutRecord"
	if _, err := s.SetIcon(ctx, owner, space, pngOf(t, 32)); err == nil {
		t.Fatal("want the injected failure")
	}
	if list, _ := s.List(ctx, owner); list[0].Icon == nil || *list[0].Icon != *g.Icon {
		t.Fatal("a failed SetIcon changed the row")
	}

	if _, err := s.DeleteIcon(ctx, third, space); !errors.Is(err, ErrNotOwner) {
		t.Fatalf("member DeleteIcon: err = %v, want ErrNotOwner", err)
	}
	d, err := s.DeleteIcon(ctx, owner, space)
	if err != nil || d.Icon != nil {
		t.Fatalf("delete = %+v, %v; want no icon", d, err)
	}
	if prof, _ := f.records[space+"/"+profileNSID+"/self"].(*bspoke.GroupProfile); prof.Icon != nil || prof.Name != "Renamed" {
		t.Fatalf("profile after delete = %+v; want no icon, name kept", prof)
	}
	if _, err := s.iconFor(ctx, third, space, c); !errors.Is(err, ErrIconNotFound) {
		t.Fatalf("after delete: err = %v, want ErrIconNotFound", err)
	}
	if _, err := s.DeleteIcon(ctx, owner, space); err != nil {
		t.Fatalf("second delete: %v", err)
	}
}

func TestSubgroupIcons(t *testing.T) {
	ctx := context.Background()
	s, f, parent := groupWithMembers(t)
	listed, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Carpool", ClientKey: "sub-key-01"})
	if err != nil {
		t.Fatal(err)
	}
	secret, err := s.CreateSubgroup(ctx, other, SubgroupInput{Parent: parent, Name: "Surprise", Secret: true, ClientKey: "sub-key-02"})
	if err != nil {
		t.Fatal(err)
	}
	for _, sg := range []string{listed.Space, secret.Space} {
		g, err := s.SetIcon(ctx, other, sg, pngOf(t, 64))
		if err != nil || g.Icon == nil || g.Parent == nil {
			t.Fatalf("SetIcon(%s) = %+v, %v", sg, g, err)
		}
		prof, _ := f.records[sg+"/"+profileNSID+"/self"].(*bspoke.GroupProfile)
		if prof == nil || prof.Icon == nil || prof.Parent == nil || *prof.Parent != parent {
			t.Fatalf("subgroup profile = %+v; want icon and parent", prof)
		}
		c, _ := cid.Decode(*g.Icon)
		_, err = s.iconFor(ctx, third, sg, c) // in the parent, not the subgroup
		if sg == listed.Space && err != nil {
			t.Fatalf("parent member, listed subgroup: %v", err)
		}
		if sg == secret.Space && !errors.Is(err, ErrIconNotFound) {
			t.Fatalf("parent member, secret subgroup: err = %v, want ErrIconNotFound", err)
		}
	}
}
