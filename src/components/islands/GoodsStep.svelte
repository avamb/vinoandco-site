<script lang="ts">
  /** The goods list of the purchase modal: the event's shop goods with quantities and the age tick. */
  import { maxGoods, variantLabel, type ShopSelection } from '../../arena/shop.ts';
  import type { ShopOffers } from '../../arena/types.ts';
  import { fmt } from '../../lib/purchase.ts';

  interface Props {
    t: { intro: string; age: string; less: string; more: string };
    offers: ShopOffers | null;
    chosen: ShopSelection;
    onChange: (variantId: string, quantity: number) => void;
    money: (minor: number, currency?: string) => string;
    imageUrl: (path: string) => string;
    /** Show the age tick: the shop has an age limit and something is chosen. */
    showAge: boolean;
    minAge: number | null;
    ageConfirmed: boolean;
    ageError: boolean;
    disabled: boolean;
  }
  let { t, offers, chosen, onChange, money, imageUrl, showAge, minAge, ageConfirmed = $bindable(), ageError, disabled }: Props = $props();
</script>

{#if offers}
  <p class="vino-goods-intro">{t.intro}</p>
  <ul class="vino-goods">
    {#each offers.items as offer (offer.product_id)}
      <li class="vino-goods-item">
        {#if offer.image_url}<img class="vino-goods-img" src={imageUrl(offer.image_url)} alt="" width="72" height="72" loading="lazy" />{/if}
        <div class="vino-goods-body">
          <strong class="vino-goods-title">{offer.title}</strong>
          {#if offer.description}<p class="vino-goods-text">{offer.description}</p>{/if}
          {#each offer.variants as v (v.id)}
            {@const label = variantLabel(v.title)}
            {@const name = [offer.title, label].filter(Boolean).join(' · ')}
            {@const n = chosen[v.id] ?? 0}
            <div class="vino-goods-variant">
              <span class="vino-goods-price">{#if label}<bdi>{label}</bdi>{' · '}{/if}{money(v.price_minor, offers.currency)}</span>
              <div class="vino-qty-row" role="group" aria-label={name}>
                <button type="button" class="vino-qty-btn" aria-label={fmt(t.less, name)} onclick={() => onChange(v.id, n - 1)} disabled={disabled || n <= 0}>&minus;</button>
                <output class="vino-goods-qty" data-variant={v.id}>{n}</output>
                <button type="button" class="vino-qty-btn" aria-label={fmt(t.more, name)} onclick={() => onChange(v.id, n + 1)} disabled={disabled || n >= maxGoods(offer, v, chosen)}>+</button>
              </div>
            </div>
          {/each}
        </div>
      </li>
    {/each}
  </ul>
  {#if showAge && minAge !== null}
    <label class="vino-modal-check vino-goods-age">
      <input type="checkbox" bind:checked={ageConfirmed} {disabled} aria-invalid={ageError ? true : undefined} aria-describedby={ageError ? 'vino-step-error' : undefined} />
      <span>{fmt(t.age, minAge)}</span>
    </label>
  {/if}
{/if}
