// M4 S1: send one push through Expo's push API and poll its receipt.
//
//	go run . -token-file PATH [-space URI -topic SLUG -title T -body B]
//
// The token file holds one ExponentPushToken[...]; it's never printed.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

const api = "https://exp.host/--/api/v2/push/"

type message struct {
	To        string            `json:"to"`
	Title     string            `json:"title"`
	Body      string            `json:"body"`
	Data      map[string]string `json:"data"`
	ChannelID string            `json:"channelId"`
	Priority  string            `json:"priority"`
}

type ticket struct {
	Status  string         `json:"status"`
	ID      string         `json:"id"`
	Message string         `json:"message"`
	Details map[string]any `json:"details"`
}

func post(path string, in, out any) {
	b, _ := json.Marshal(in)
	resp, err := http.Post(api+path, "application/json", bytes.NewReader(b))
	if err != nil {
		log.Fatal(err)
	}
	defer resp.Body.Close()
	var raw json.RawMessage
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		log.Fatalf("%s: HTTP %d, undecodable body: %v", path, resp.StatusCode, err)
	}
	if resp.StatusCode != 200 {
		log.Fatalf("%s: HTTP %d: %s", path, resp.StatusCode, raw)
	}
	if err := json.Unmarshal(raw, out); err != nil {
		log.Fatalf("%s: %v: %s", path, err, raw)
	}
}

func main() {
	tokenFile := flag.String("token-file", "", "file holding the Expo push token")
	space := flag.String("space", "", "data.space")
	topic := flag.String("topic", "general", "data.topic")
	title := flag.String("title", "Weekend hikers · #general", "")
	body := flag.String("body", "s1a: S1 test push", "")
	flag.Parse()
	raw, err := os.ReadFile(*tokenFile)
	if err != nil {
		log.Fatal(err)
	}
	token := strings.TrimSpace(string(raw))

	msg := message{To: token, Title: *title, Body: *body, Data: map[string]string{"space": *space, "topic": *topic}, ChannelID: "messages", Priority: "high"}
	var sent struct{ Data []ticket }
	t0 := time.Now()
	post("send", []message{msg}, &sent)
	tk := sent.Data[0]
	fmt.Printf("ticket after %v: status=%s message=%q details=%v\n", time.Since(t0).Round(time.Millisecond), tk.Status, tk.Message, tk.Details)
	if tk.Status != "ok" {
		return
	}
	for i := 0; i < 30; i++ {
		time.Sleep(2 * time.Second)
		var rc struct{ Data map[string]ticket }
		post("getReceipts", map[string][]string{"ids": {tk.ID}}, &rc)
		if r, ok := rc.Data[tk.ID]; ok {
			fmt.Printf("receipt after %v: status=%s message=%q details=%v\n", time.Since(t0).Round(time.Second), r.Status, r.Message, r.Details)
			return
		}
	}
	fmt.Println("no receipt within 60 s")
}
