import type { Schema, Struct } from '@strapi/strapi';

export interface AdventDoor extends Struct.ComponentSchema {
  collectionName: 'components_advent_doors';
  info: {
    description: 'Ein T\u00FCrchen des Adventkalenders: Tag (1\u201324), Vorschaubild und Video.';
    displayName: 'T\u00FCrchen';
    icon: 'gift';
  };
  attributes: {
    day: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          max: 24;
          min: 1;
        },
        number
      >;
    poster: Schema.Attribute.Media<'images'>;
    video: Schema.Attribute.Media<'videos'>;
  };
}

export interface HallenturnierPrize extends Struct.ComponentSchema {
  collectionName: 'components_hallenturnier_prizes';
  info: {
    description: 'Ein Preis des Hallenturniers, z. B. "Pokal f\u00FCr die besten 8 Mannschaften".';
    displayName: 'Preis';
    icon: 'trophy';
  };
  attributes: {
    text: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface MatchGoal extends Struct.ComponentSchema {
  collectionName: 'components_match_goals';
  info: {
    description: 'Ein Torsch\u00FCtze des Spiels: Spieler (oder Name, z. B. "Eigentor") und Anzahl Tore.';
    displayName: 'Torsch\u00FCtze';
    icon: 'football';
  };
  attributes: {
    count: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 1;
        },
        number
      > &
      Schema.Attribute.DefaultTo<1>;
    name: Schema.Attribute.String;
    player: Schema.Attribute.Relation<'oneToOne', 'api::player.player'>;
  };
}

export interface SharedMedia extends Struct.ComponentSchema {
  collectionName: 'components_shared_media';
  info: {
    displayName: 'Media';
    icon: 'file-video';
  };
  attributes: {
    file: Schema.Attribute.Media<'images' | 'files' | 'videos'>;
  };
}

export interface SharedQuote extends Struct.ComponentSchema {
  collectionName: 'components_shared_quotes';
  info: {
    displayName: 'Quote';
    icon: 'indent';
  };
  attributes: {
    body: Schema.Attribute.Text;
    title: Schema.Attribute.String;
  };
}

export interface SharedRichText extends Struct.ComponentSchema {
  collectionName: 'components_shared_rich_texts';
  info: {
    description: '';
    displayName: 'Rich text';
    icon: 'align-justify';
  };
  attributes: {
    body: Schema.Attribute.RichText;
  };
}

export interface SharedSeo extends Struct.ComponentSchema {
  collectionName: 'components_shared_seos';
  info: {
    description: '';
    displayName: 'Seo';
    icon: 'allergies';
    name: 'Seo';
  };
  attributes: {
    metaDescription: Schema.Attribute.Text & Schema.Attribute.Required;
    metaTitle: Schema.Attribute.String & Schema.Attribute.Required;
    shareImage: Schema.Attribute.Media<'images'>;
  };
}

export interface SharedSlider extends Struct.ComponentSchema {
  collectionName: 'components_shared_sliders';
  info: {
    description: '';
    displayName: 'Slider';
    icon: 'address-book';
  };
  attributes: {
    files: Schema.Attribute.Media<'images', true>;
  };
}

export interface ShopChoice extends Struct.ComponentSchema {
  collectionName: 'components_shop_choices';
  info: {
    description: 'Eine w\u00E4hlbare Option, z. B. "L/XL". Ein Preis ersetzt den Artikelpreis, wenn diese Option gew\u00E4hlt wird.';
    displayName: 'Auswahlm\u00F6glichkeit';
    icon: 'check';
  };
  attributes: {
    label: Schema.Attribute.String & Schema.Attribute.Required;
    price: Schema.Attribute.Decimal &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      >;
  };
}

export interface ShopOptionGroup extends Struct.ComponentSchema {
  collectionName: 'components_shop_option_groups';
  info: {
    description: 'Auswahl (z. B. Gr\u00F6\u00DFe mit S/M, L/XL) oder Textfeld (z. B. Initialen, Gutschein-Betrag) im Bestellformular.';
    displayName: 'Optionsgruppe';
    icon: 'bulletList';
  };
  attributes: {
    choices: Schema.Attribute.Component<'shop.choice', true>;
    kind: Schema.Attribute.Enumeration<['Auswahl', 'Text']> &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'Auswahl'>;
    label: Schema.Attribute.String & Schema.Attribute.Required;
    placeholder: Schema.Attribute.String;
    required: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
  };
}

export interface TournamentEvent extends Struct.ComponentSchema {
  collectionName: 'components_tournament_events';
  info: {
    description: 'Ein erfasstes Ereignis (Typ = Schl\u00FCssel eines Ereignistyps des Turniers).';
    displayName: 'Spielereignis';
    icon: 'clock';
  };
  attributes: {
    minute: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      >;
    player: Schema.Attribute.String;
    side: Schema.Attribute.Enumeration<['home', 'away']> &
      Schema.Attribute.Required;
    type: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

export interface TournamentEventType extends Struct.ComponentSchema {
  collectionName: 'components_tournament_event_types';
  info: {
    description: 'Was w\u00E4hrend eines Spiels erfasst wird (Tor, Karte, 180er \u2026). Wirkung "goal" z\u00E4hlt ein Tor f\u00FCr das eigene Team, "ownGoal" f\u00FCr den Gegner. Ereignisse mit gleicher Statistik (z. B. "Karten") werden gemeinsam gez\u00E4hlt; Strafpunkte ergeben die Fair-Play-Wertung.';
    displayName: 'Ereignistyp';
    icon: 'bulletList';
  };
  attributes: {
    color: Schema.Attribute.String;
    effect: Schema.Attribute.Enumeration<['none', 'goal', 'ownGoal']> &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'none'>;
    icon: Schema.Attribute.String;
    key: Schema.Attribute.String & Schema.Attribute.Required;
    label: Schema.Attribute.String & Schema.Attribute.Required;
    penaltyPoints: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<0>;
    stat: Schema.Attribute.String;
  };
}

export interface TournamentPlayer extends Struct.ComponentSchema {
  collectionName: 'components_tournament_players';
  info: {
    description: 'Spieler eines Turnierteams.';
    displayName: 'Spieler';
    icon: 'user';
  };
  attributes: {
    name: Schema.Attribute.String & Schema.Attribute.Required;
    number: Schema.Attribute.Integer &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      >;
  };
}

export interface TournamentScoring extends Struct.ComponentSchema {
  collectionName: 'components_tournament_scorings';
  info: {
    description: 'Punkte f\u00FCr Sieg/Remis/Niederlage, ob Remis erlaubt sind und wie das Ergebnis hei\u00DFt (Tore, S\u00E4tze, Punkte). Mit S\u00E4tzen (Darts) ist das Ergebnis die Anzahl gewonnener S\u00E4tze, die Legs stehen in den Satzdetails.';
    displayName: 'Wertung';
    icon: 'chartBubble';
  };
  attributes: {
    drawsAllowed: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<true>;
    pointsDraw: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<1>;
    pointsLoss: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<0>;
    pointsWin: Schema.Attribute.Integer &
      Schema.Attribute.Required &
      Schema.Attribute.SetMinMax<
        {
          min: 0;
        },
        number
      > &
      Schema.Attribute.DefaultTo<3>;
    scoreUnit: Schema.Attribute.String &
      Schema.Attribute.Required &
      Schema.Attribute.DefaultTo<'Tore'>;
    setsMode: Schema.Attribute.Boolean & Schema.Attribute.DefaultTo<false>;
  };
}

export interface TournamentTimelineItem extends Struct.ComponentSchema {
  collectionName: 'components_tournament_timeline_items';
  info: {
    description: 'Ein Punkt im Ablauf des Turniertags (z. B. 09:30 Gruppenphase).';
    displayName: 'Ablauf-Punkt';
    icon: 'clock';
  };
  attributes: {
    text: Schema.Attribute.String;
    time: Schema.Attribute.String;
    title: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

declare module '@strapi/strapi' {
  export namespace Public {
    export interface ComponentSchemas {
      'advent.door': AdventDoor;
      'hallenturnier.prize': HallenturnierPrize;
      'match.goal': MatchGoal;
      'shared.media': SharedMedia;
      'shared.quote': SharedQuote;
      'shared.rich-text': SharedRichText;
      'shared.seo': SharedSeo;
      'shared.slider': SharedSlider;
      'shop.choice': ShopChoice;
      'shop.option-group': ShopOptionGroup;
      'tournament.event': TournamentEvent;
      'tournament.event-type': TournamentEventType;
      'tournament.player': TournamentPlayer;
      'tournament.scoring': TournamentScoring;
      'tournament.timeline-item': TournamentTimelineItem;
    }
  }
}
