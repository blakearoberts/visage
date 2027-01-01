projects := $(dir $(wildcard packages/*/native/Makefile examples/*/native/Makefile))

.PHONY: all $(projects)
all: $(projects)

$(projects):
	@$(MAKE) -C $@
