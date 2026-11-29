package main

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"os"
	"strings"
)

func main() {
	var files map[string]string
	if err := json.NewDecoder(os.Stdin).Decode(&files); err != nil {
		panic(err)
	}
	results := map[string]int{}
	for name, source := range files {
		parsed, err := parser.ParseFile(token.NewFileSet(), name, source, parser.ParseComments)
		if err != nil {
			panic(err)
		}
		count := 0
		for _, group := range parsed.Comments {
			for _, comment := range group.List {
				if strings.HasPrefix(comment.Text, "//nolint") {
					suffix := strings.TrimPrefix(comment.Text, "//nolint")
					if suffix == "" || strings.HasPrefix(suffix, ":") || strings.HasPrefix(suffix, " ") || strings.HasPrefix(suffix, "\t") {
						count++
					}
				}
			}
		}
		results[name] = count
	}
	if err := json.NewEncoder(os.Stdout).Encode(results); err != nil {
		panic(err)
	}
}
